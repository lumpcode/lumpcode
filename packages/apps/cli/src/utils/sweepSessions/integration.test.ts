import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { followupRecordForTest, followupsDirForTest } from '../../testing/followupRecordFixtures';
import { execGit } from '../execGit';
import { getGitCommitMessage } from '../getGitCommitMessage/main';
import { readOwnStartId, readProcessStartId } from '../processStartId';
import { openSessionRegistry, type SessionRecord } from '../sessionRegistry';
import { sessionRegistryPath } from '../workerPaths';
import { sweepSessions } from './main';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

describe('sweepSessions', () => {
  let project: Awaited<ReturnType<typeof createExecutorProject>>;
  let liveOwner: SessionRecord['owner'];

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'sweep-sessions-' });
    liveOwner = { pid: process.pid, startId: await readOwnStartId() };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  function record(overrides: Partial<SessionRecord> & Pick<SessionRecord, 'sessionId'>): SessionRecord {
    return {
      lump: 'lump',
      context: 'ctx',
      command: 'claude-code',
      loadable: true,
      cwd: '/workspace',
      baseBranch: 'main',
      discoveryBranch: 'main',
      lifespan: 'ephemeral',
      owner: liveOwner,
      lastUsedAt: daysAgo(1),
      ...overrides,
    };
  }

  const registry = () => openSessionRegistry({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, logger: createSpyLogger() });

  async function put(...records: SessionRecord[]): Promise<void> {
    const opened = registry();
    for (const r of records) await opened.put(r);
  }

  async function sweep() {
    const spawned = vi.fn();
    const logger = createSpyLogger();
    const result = await sweepSessions({
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
      logger,
      now: NOW,
      spawnSessionDeletion: spawned,
    });
    const taken = Object.fromEntries(result.taken.map(({ record: r, reason }) => [r.sessionId, reason]));
    return { taken, spawned, logger };
  }

  async function remainingIds(): Promise<string[]> {
    return (await registry().list()).map((r) => r.sessionId).sort();
  }

  /** A process that existed and was killed: its owner is dead. */
  async function deadOwner(): Promise<SessionRecord['owner']> {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    const pid = child.pid!;
    const startId = (await readProcessStartId(pid)) ?? 'unknown';
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    return { pid, startId };
  }

  function commitMarker(contextName: string): void {
    execGit(`commit -q --allow-empty -m ${JSON.stringify(getGitCommitMessage({ lumpName: 'lump', contextName }))}`, project.projectRoot);
  }

  it('takes an ephemeral record of a dead process and keeps one of a live process', async () => {
    await put(record({ sessionId: 'dead', owner: await deadOwner() }), record({ sessionId: 'live' }));

    const { taken, spawned, logger } = await sweep();

    expect(taken).toEqual({ dead: 'ownerDead' });
    expect(await remainingIds()).toEqual(['live']);
    expect(spawned).toHaveBeenCalledTimes(1);
    expect(spawned.mock.calls[0]![0]).toMatchObject({
      records: [expect.objectContaining({ sessionId: 'dead' })],
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
    });
    expect(logger.info).toHaveBeenCalledWith('Session deleted (ownerDead): lump / ctx / anonymous (claude-code dead)');
  });

  it('keeps a context record of a dead process, and takes context records idle past maxIdleDays only', async () => {
    await put(
      record({ sessionId: 'old', name: 'old', lifespan: 'context', maxIdleDays: 30, lastUsedAt: daysAgo(31), owner: await deadOwner() }),
      record({ sessionId: 'recent', name: 'recent', lifespan: 'context', maxIdleDays: 30, lastUsedAt: daysAgo(29) }),
      record({ sessionId: 'default-30', name: 'default', lifespan: 'context', lastUsedAt: daysAgo(31) }),
    );

    const { taken, logger } = await sweep();

    expect(taken).toEqual({ 'old': 'idle', 'default-30': 'idle' });
    expect(await remainingIds()).toEqual(['recent']);
    expect(logger.info).toHaveBeenCalledWith('Session deleted (idle): lump / ctx / old (claude-code old)');
  });

  it('takes a context record whose context is finished on origin/<baseBranch>, not a branchPushed one', async () => {
    commitMarker('done');
    execGit('push -q origin main', project.projectRoot);
    execGit('switch -q -c lump/lump/pushed', project.projectRoot);
    commitMarker('pushed');
    execGit('push -q origin lump/lump/pushed', project.projectRoot);
    execGit('switch -q main', project.projectRoot);
    await put(
      record({ sessionId: 'finished', context: 'done', name: 'w', lifespan: 'context' }),
      record({ sessionId: 'open', context: 'pushed', name: 'w', lifespan: 'context' }),
    );

    const { taken } = await sweep();

    expect(taken).toEqual({ finished: 'contextFinished' });
    expect(await remainingIds()).toEqual(['open']);
  });

  it('a failed status read deletes nothing in its group, and the other groups are still swept', async () => {
    commitMarker('done');
    execGit('push -q origin main', project.projectRoot);
    await put(
      record({ sessionId: 'unreadable', context: 'done', name: 'w', lifespan: 'context', baseBranch: 'gone' }),
      record({ sessionId: 'other-lump', context: 'done', name: 'w', lifespan: 'context', lump: 'other' }),
      record({ sessionId: 'finished-main', context: 'done', name: 'w2', lifespan: 'context' }),
    );

    const { taken, logger } = await sweep();

    expect(taken).toEqual({ 'finished-main': 'contextFinished' });
    expect(await remainingIds()).toEqual(['other-lump', 'unreadable']);
    expect(logger.warnings.some((w) => w.includes('statuses of lump on gone not read'))).toBe(true);
  });

  it('does not sweep a registry of a newer version', async () => {
    const filePath = sessionRegistryPath({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const content = JSON.stringify({ version: 2, sessions: [record({ sessionId: 'dead', owner: await deadOwner() })] });
    await fs.writeFile(filePath, content);

    const { taken, spawned } = await sweep();

    expect(taken).toEqual({});
    expect(spawned).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, 'utf8')).toBe(content);
  });

  it('is a no-op on a missing or empty registry: no child', async () => {
    const missing = await sweep();
    expect(missing.taken).toEqual({});
    expect(missing.spawned).not.toHaveBeenCalled();

    await put(record({ sessionId: 'live' }));
    await registry().take(() => true);
    const empty = await sweep();
    expect(empty.taken).toEqual({});
    expect(empty.spawned).not.toHaveBeenCalled();
  });

  it('never throws: a failing spawn is logged, the records are already gone', async () => {
    await put(record({ sessionId: 'dead', owner: await deadOwner() }));
    const logger = createSpyLogger();
    const result = await sweepSessions({
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
      logger,
      now: NOW,
      spawnSessionDeletion: () => { throw new Error('spawn EAGAIN'); },
    });
    expect(result.taken.map(({ record: r }) => r.sessionId)).toEqual(['dead']);
    expect(await remainingIds()).toEqual([]);
    expect(logger.warnings.some((w) => w.includes('spawn EAGAIN'))).toBe(true);
  });

  // followup-host: unskip in the impl stage.
  it.skip('keeps a finished context record an active followup holds by (lump, context, normalized cwd); idle past maxIdleDays still applies', async () => {
    commitMarker('done');
    execGit('push -q origin main', project.projectRoot);
    const workspace = path.join(project.projectRoot, '..', path.basename(project.projectRoot) + '-followup-ws');
    await fs.mkdir(workspace, { recursive: true });
    const followups = followupsDirForTest({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });
    await fs.mkdir(followups, { recursive: true });
    const followup = followupRecordForTest({ id: 'le-active01', lumpName: 'lump', workspacePath: workspace, contextNames: ['done'] });
    await fs.writeFile(path.join(followups, 'le-active01.json'), JSON.stringify(followup));
    // An unnormalized spelling of the same folder still matches.
    const sameCwd = path.join(workspace, '.');
    await put(
      record({ sessionId: 'held', context: 'done', name: 'w', lifespan: 'context', cwd: sameCwd }),
      record({ sessionId: 'other-cwd', context: 'done', name: 'w2', lifespan: 'context', cwd: project.projectRoot }),
      record({ sessionId: 'held-idle', context: 'done', name: 'w3', lifespan: 'context', cwd: workspace, maxIdleDays: 30, lastUsedAt: daysAgo(31) }),
    );

    try {
      const { taken } = await sweep();

      expect(taken).toEqual({ 'other-cwd': 'contextFinished', 'held-idle': 'idle' });
      expect(await remainingIds()).toEqual(['held']);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});
