import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { followupRecordForTest, followupsDirForTest } from '../../testing/followupRecordFixtures';
import { contextsLumpConfig, createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { execGit } from '../execGit';
import type { ProcessOwner } from '../fileQueue';
import { readGroupCronState, writeGroupCronState } from '../groupCronState';
import { createTickState, runOrchestratorTick, type TickState } from './main';

const OWNER: ProcessOwner = { pid: process.pid, startId: 'tick-test' };
const LUMP = contextsLumpConfig({ contexts: [['c', 1]] });

describe('runOrchestratorTick', () => {
  let project: OrchestratorProject;
  let state: TickState;

  beforeEach(async () => {
    project = await createOrchestratorProject({ prefix: 'orchestrator-tick-' });
    state = createTickState();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  async function tick(now: string, networkTimeoutMs?: number) {
    return runOrchestratorTick({
      ...(networkTimeoutMs !== undefined ? { networkTimeoutMs } : {}),
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
      localConfig: await project.localConfig(),
      state,
      dueQueue: project.dueQueue,
      logger: createSpyLogger(),
      now: new Date(now),
    });
  }

  const cron = (groupId = 'g') => readGroupCronState({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, groupId });
  const queuedIds = async () => (await project.dueQueue.list('queued')).map(({ item }) => item.id).sort();

  it('a due group writes its cycle as due items, weights 3 and 1 interleaved, then lastFiredAt', async () => {
    await project.lump('a', LUMP);
    await project.lump('b', LUMP);
    await project.group('g', { discoveryBranch: 'main', weights: { a: 3 } });

    // A new group starts at now and fires nothing.
    expect(await tick('2026-12-13T10:02:00Z')).toEqual({ written: 0 });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:02:00.000Z' });

    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 4 });
    const items = (await project.dueQueue.list('queued')).map(({ item }) => item).sort((x, y) => x.cyclePosition - y.cyclePosition);
    expect(items.map((item) => [item.id, item.lumpName])).toEqual([
      ['cron-g-20261213T100500Z-0', 'a'],
      ['cron-g-20261213T100500Z-1', 'a'],
      ['cron-g-20261213T100500Z-2', 'b'],
      ['cron-g-20261213T100500Z-3', 'a'],
    ]);
    expect(items[0]).toMatchObject({ version: 1, trigger: 'cron', groupId: 'g', dueAt: '2026-12-13T10:05:00.000Z' });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:05:00.000Z' });
  });

  it('a crash between the due items and lastFiredAt does not enqueue twice', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await tick('2026-12-13T10:05:10Z');
    expect(await queuedIds()).toEqual(['cron-g-20261213T100500Z-0']);

    // The crash: the items were written, lastFiredAt was not. The item was even planned since.
    const setLastFired = (lastFiredAt: string) =>
      writeGroupCronState({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, groupId: 'g', lastFiredAt });
    await setLastFired('2026-12-13T10:02:00.000Z');
    expect(await tick('2026-12-13T10:05:20Z')).toEqual({ written: 0 });
    expect(await queuedIds()).toEqual(['cron-g-20261213T100500Z-0']);

    expect(await project.dueQueue.claim('cron-g-20261213T100500Z-0', OWNER)).toBe(true);
    await project.dueQueue.complete('cron-g-20261213T100500Z-0', { status: 'nothingToDo', finishedAt: new Date().toISOString() });
    await setLastFired('2026-12-13T10:02:00.000Z');
    expect(await tick('2026-12-13T10:05:30Z')).toEqual({ written: 0 });
    expect(await queuedIds()).toEqual([]);
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:05:00.000Z' });
  });

  it('a crash in the middle of writing a cycle completes that cycle at the next tick', async () => {
    await project.lump('a', LUMP);
    await project.lump('b', LUMP);
    await project.group('g', { discoveryBranch: 'main', weights: { a: 3 } });
    await tick('2026-12-13T10:02:00Z');
    await tick('2026-12-13T10:05:10Z');
    // The crash: positions 0 and 1 were written, 2 and 3 and lastFiredAt were not.
    const queueDir = path.join(project.globalConfigFolderPath, 'workers', EXECUTOR_TEST_PROJECT, 'queues', 'due', 'queued');
    await fs.rm(path.join(queueDir, 'cron-g-20261213T100500Z-2.json'));
    await fs.rm(path.join(queueDir, 'cron-g-20261213T100500Z-3.json'));
    await writeGroupCronState({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, groupId: 'g', lastFiredAt: '2026-12-13T10:02:00.000Z' });

    expect(await tick('2026-12-13T10:05:20Z')).toEqual({ written: 2 });
    expect(await queuedIds()).toEqual([0, 1, 2, 3].map((position) => `cron-g-20261213T100500Z-${position}`));
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:05:00.000Z' });
  });

  it('a fire while the group still has due items queued or running is coalesced', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await tick('2026-12-13T10:05:10Z');
    expect(await project.dueQueue.claim('cron-g-20261213T100500Z-0', OWNER)).toBe(true);

    expect(await tick('2026-12-13T10:10:05Z')).toEqual({ written: 0 });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:10:00.000Z' });
    expect((await project.dueQueue.list('running')).map(({ item }) => item.id)).toEqual(['cron-g-20261213T100500Z-0']);

    await project.dueQueue.complete('cron-g-20261213T100500Z-0', { status: 'planned', finishedAt: new Date().toISOString() });
    expect(await tick('2026-12-13T10:15:05Z')).toEqual({ written: 1 });
    expect(await queuedIds()).toEqual(['cron-g-20261213T101500Z-0']);
  });

  it('a lump that exists only on another watched branch is in the cycle; include and exclude filter', async () => {
    await project.lump('a', LUMP);
    await project.lump('docs', LUMP);
    await project.lump('c', LUMP, 'feature/x');
    await project.group('g', { discoveryBranch: 'main', exclude: ['docs'] });
    await tick('2026-12-13T10:02:00Z');
    await tick('2026-12-13T10:05:10Z');
    expect((await project.dueQueue.list('queued')).map(({ item }) => item.lumpName).sort()).toEqual(['a', 'c']);
    expect(state.watchedBranches).toEqual(['main', 'feature/x']);
  });

  it('a folder under .lumpcode/lumps/ whose name is not a lump name is not in the cycle', async () => {
    await project.lump('a', LUMP);
    await project.lump('café', LUMP);
    await project.lump('my.lump', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await tick('2026-12-13T10:05:10Z');
    expect(state.branchReads.get('main')?.lumpNames).toEqual(['a']);
    expect((await project.dueQueue.list('queued')).map(({ item }) => item.lumpName)).toEqual(['a']);
  });

  it('after a restart during a fetch outage, reads each branch at its local tracking ref and keeps its groups', async () => {
    await project.lump('a', LUMP);
    await project.lump('c', LUMP, 'feature/x');
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    expect(state.readComplete).toBe(true);

    // The restart: a fresh state; ls-remote works, but every fetch fails (its private refs cannot be written).
    state = createTickState();
    const privateRefs = path.join(project.projectRoot, '.git', 'refs', 'lumpcode');
    await fs.rm(privateRefs, { recursive: true, force: true });
    await fs.writeFile(privateRefs, 'not a folder');
    await tick('2026-12-13T10:03:00Z');

    expect(state.groups.map((group) => [group.id, group.state])).toEqual([['g', 'ok']]);
    expect(state.branchReads.get('feature/x')?.lumpNames).toEqual(['a', 'c']);
    expect(state.readComplete).toBe(true);
  });

  it('a hung remote fails the tick after the network timeout and keeps the last shas and groups', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    const shas = new Map(state.remoteShas);

    const script = path.join(project.projectRoot, '..', `hung-upload-pack-${process.pid}.sh`);
    await fs.writeFile(script, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
    execGit(`config remote.origin.uploadpack ${script}`, project.projectRoot);
    const startedAt = Date.now();
    await tick('2026-12-13T10:03:00Z', 500);

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(state.remoteShas).toEqual(shas);
    expect(state.groups.map((group) => [group.id, group.state])).toEqual([['g', 'ok']]);
    await fs.rm(script, { force: true });
  });

  it('sweeps sessions once per tick, after the ref refresh, and a throwing sweep does not stop the tick', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    const sweep = vi.fn().mockImplementation(async () => {
      // The ref refresh ran first: the tick already read the remote's heads.
      expect(state.remoteShas.size).toBeGreaterThan(0);
      throw new Error('registry locked');
    });
    const logger = createSpyLogger();

    const result = await runOrchestratorTick({
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
      localConfig: await project.localConfig(),
      state,
      dueQueue: project.dueQueue,
      logger,
      now: new Date('2026-12-13T10:02:00Z'),
      sweepSessions: sweep,
    });

    expect(sweep).toHaveBeenCalledTimes(1);
    expect(sweep).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: project.projectRoot, projectName: EXECUTOR_TEST_PROJECT }));
    expect(result.written).toBe(0);
    expect(state.groups.map((group) => [group.id, group.state])).toEqual([['g', 'ok']]);
    expect(logger.warnings).toContain('Session sweep failed: registry locked');
  });

  it('an unchanged ls-remote reads nothing again', async () => {
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    const read = state.branchReads.get('main');
    expect(read?.groups.groups.map((group) => group.id)).toEqual(['g']);
    await tick('2026-12-13T10:02:30Z');
    expect(state.branchReads.get('main')).toBe(read);
  });

  it('creates no worktree, moves no slot and loads no lump config', async () => {
    const marker = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'tick-marker-')), 'loaded');
    await project.lump(
      'explosive',
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'loaded');\nthrow new Error('never load me');\nexport default {};\n`,
    );
    await project.group('g', { discoveryBranch: 'main' });
    await project.push('feature/x', { 'x.txt': 'x' });
    const head = execGit('rev-parse HEAD', project.projectRoot);
    await tick('2026-12-13T10:02:00Z');
    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 1 });

    await expect(fs.access(marker)).rejects.toThrow();
    expect(project.worktrees()).toHaveLength(1);
    expect(execGit('rev-parse HEAD', project.projectRoot)).toBe(head);
    expect(execGit('rev-parse --abbrev-ref HEAD', project.projectRoot)).toBe('main');
    await expect(fs.access(path.join(project.projectRoot, '.lumpcode', 'discovery'))).rejects.toThrow();
    // The refs were refreshed though: origin/feature/x exists locally.
    expect(execGit('rev-parse origin/feature/x', project.projectRoot)).toBe(project.remoteSha('feature/x'));
    await fs.rm(path.dirname(marker), { recursive: true, force: true });
  });

  it('a force-push on a watched branch updates origin/<b> and its groups', async () => {
    await project.push('feature/x', { '.lumpcode/groups/fx.json': JSON.stringify({ discoveryBranch: 'feature/x', cron: '0 * * * *' }) });
    await tick('2026-12-13T10:02:00Z');
    expect(state.groups.map((group) => [group.id, group.config?.cron.expression])).toEqual([['fx', '0 * * * *']]);

    const rewritten = await project.push(
      'feature/x',
      { '.lumpcode/groups/fx.json': JSON.stringify({ discoveryBranch: 'feature/x', cron: '30 * * * *' }) },
      { force: true },
    );
    await tick('2026-12-13T10:02:30Z');
    expect(execGit('rev-parse origin/feature/x', project.projectRoot)).toBe(rewritten);
    expect(state.groups.map((group) => [group.id, group.config?.cron.expression])).toEqual([['fx', '30 * * * *']]);
  });

  it('a watched branch deleted on the remote loses its tracking ref, so its local branch shows its upstream gone', async () => {
    await project.push('feature/x', { '.lumpcode/groups/fx.json': JSON.stringify({ discoveryBranch: 'feature/x', cron: '0 * * * *' }) });
    await tick('2026-12-13T10:02:00Z');
    execGit('branch --track feature/x origin/feature/x', project.projectRoot);

    execGit('branch -D feature/x', project.remoteDir);
    await tick('2026-12-13T10:02:30Z');

    expect(() => execGit('rev-parse --verify -q origin/feature/x', project.projectRoot)).toThrow();
    expect(execGit("for-each-ref '--format=%(upstream:track)' refs/heads/feature/x", project.projectRoot)).toBe('[gone]');
    expect(state.groups.map((group) => [group.id, group.implicit])).toEqual([['default', true]]);
  });

  it('a watched branch deleted while no orchestrator ran still loses its tracking ref at the next one\'s first tick', async () => {
    await project.push('feature/x', { '.lumpcode/groups/fx.json': JSON.stringify({ discoveryBranch: 'feature/x', cron: '0 * * * *' }) });
    await tick('2026-12-13T10:02:00Z');
    execGit('branch --track feature/x origin/feature/x', project.projectRoot);

    execGit('branch -D feature/x', project.remoteDir);
    state = createTickState();
    await tick('2026-12-13T10:02:30Z');

    expect(() => execGit('rev-parse --verify -q origin/feature/x', project.projectRoot)).toThrow();
    expect(execGit("for-each-ref '--format=%(upstream:track)' refs/heads/feature/x", project.projectRoot)).toBe('[gone]');
  });

  it('a crash between the due items of a cycle, then a tick after the next occurrence: the missing position is written, the new occurrence coalesces', async () => {
    await project.lump('a', LUMP);
    await project.lump('b', LUMP);
    await project.lump('c', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 3 });
    // The crash: positions 0 and 1 were written, 2 and lastFiredAt were not; position 0 is even planned since.
    const queueDir = path.join(project.globalConfigFolderPath, 'workers', EXECUTOR_TEST_PROJECT, 'queues', 'due', 'queued');
    await fs.rm(path.join(queueDir, 'cron-g-20261213T100500Z-2.json'));
    await writeGroupCronState({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, groupId: 'g', lastFiredAt: '2026-12-13T10:02:00.000Z' });
    expect(await project.dueQueue.claim('cron-g-20261213T100500Z-0', OWNER)).toBe(true);
    await project.dueQueue.complete('cron-g-20261213T100500Z-0', { status: 'planned', finishedAt: new Date().toISOString() });

    expect(await tick('2026-12-13T10:10:05Z')).toEqual({ written: 1 });
    expect(await queuedIds()).toEqual(['cron-g-20261213T100500Z-1', 'cron-g-20261213T100500Z-2']);
    const cycle = [...(await project.dueQueue.list('queued')), ...(await project.dueQueue.list('done'))].map(({ item }) => item.lumpName).sort();
    expect(cycle).toEqual(['a', 'b', 'c']);
    // The 10:10 occurrence coalesced: nothing of it is written.
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:10:00.000Z' });
  });

  it('a cycle that was written whole is not extended at the next occurrence: a lump added since waits for the next fire', async () => {
    await project.lump('a', LUMP);
    await project.lump('b', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 2 });
    await project.lump('c', LUMP);

    // Its two items are still queued: the 10:10 occurrence coalesces and writes nothing for 10:05.
    expect(await tick('2026-12-13T10:10:05Z')).toEqual({ written: 0 });
    expect(await queuedIds()).toEqual(['cron-g-20261213T100500Z-0', 'cron-g-20261213T100500Z-1']);
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:10:00.000Z' });
  });

  it('a group disabled for a while then ok again fires nothing at once, after a restart too, and fires at its next occurrence', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await project.group('g', { discoveryBranch: 'main', disabled: true });
    expect(await tick('2026-12-13T10:03:00Z')).toEqual({ written: 0 });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:03:00.000Z' });
    // Disabled across the 10:05 occurrence: lastFiredAt follows now.
    expect(await tick('2026-12-13T10:07:00Z')).toEqual({ written: 0 });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:07:00.000Z' });

    await project.group('g', { discoveryBranch: 'main' });
    // A restart: the tick state is new, the cron state on disk is kept.
    state = createTickState();
    expect(await tick('2026-12-13T10:08:00Z')).toEqual({ written: 0 });
    expect(await queuedIds()).toEqual([]);
    expect(await tick('2026-12-13T10:10:05Z')).toEqual({ written: 1 });
    expect(await queuedIds()).toEqual(['cron-g-20261213T101000Z-0']);
  });

  it('an invalid group file moves lastFiredAt to now too', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await project.push('main', { '.lumpcode/groups/g.json': '{ not json' });
    await tick('2026-12-13T10:07:00Z');
    expect(state.groups.map((group) => group.state)).toEqual(['invalidFile']);
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:07:00.000Z' });
  });

  it('a group file deleted then restored starts as a new group', async () => {
    await project.lump('a', LUMP);
    await project.group('g', { discoveryBranch: 'main' });
    await tick('2026-12-13T10:02:00Z');
    await project.push('main', { '.lumpcode/groups/g.json': null });
    await tick('2026-12-13T10:03:00Z');
    expect(await cron()).toBeUndefined();

    await project.group('g', { discoveryBranch: 'main' });
    // Past the 10:05 occurrence: a new group starts at now and fires nothing.
    expect(await tick('2026-12-13T10:06:00Z')).toEqual({ written: 0 });
    expect(await cron()).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:06:00.000Z' });
    expect(await tick('2026-12-13T10:10:05Z')).toEqual({ written: 1 });
  });

  it('without any group files, the implicit default group fires every 5 minutes for all lumps, and disappears once a real group is pushed', async () => {
    await project.lump('a', LUMP);
    await project.lump('b', LUMP, 'feature/x');

    expect(await tick('2026-12-13T10:02:00Z')).toEqual({ written: 0 });
    expect(state.groups.map((group) => [group.id, group.discoveryBranch, group.implicit, group.state])).toEqual([['default', 'main', true, 'ok']]);
    expect(await cron('default')).toEqual({ version: 1, lastFiredAt: '2026-12-13T10:02:00.000Z' });

    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 2 });
    expect((await project.dueQueue.list('queued')).map(({ item }) => [item.groupId, item.lumpName]).sort()).toEqual([
      ['default', 'a'],
      ['default', 'b'],
    ]);

    await project.group('g', { discoveryBranch: 'main', include: ['a'] });
    await tick('2026-12-13T10:06:00Z');
    expect(state.groups.map((group) => [group.id, group.implicit])).toEqual([['g', undefined]]);
    expect(await cron('default')).toBeUndefined();
  });

  it('an exact primaryBranches entry missing on the remote does not hold the read back: the implicit default group fires', async () => {
    await project.cleanup();
    project = await createOrchestratorProject({ prefix: 'orchestrator-tick-', localJson: { primaryBranches: ['main', 'release'] } });
    await project.lump('a', LUMP);

    expect(await tick('2026-12-13T10:02:00Z')).toEqual({ written: 0 });
    expect(state.watchedBranches).toEqual(['main', 'release']);
    expect(state.readComplete).toBe(true);
    expect(state.groups.map((group) => [group.id, group.implicit, group.state])).toEqual([['default', true, 'ok']]);

    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 1 });
    expect((await project.dueQueue.list('queued')).map(({ item }) => [item.groupId, item.lumpName])).toEqual([['default', 'a']]);
  });

  it('legacy .lumpcode/daemons/ without groups suppresses the implicit default group', async () => {
    await project.lump('a', LUMP);
    await project.push('main', { '.lumpcode/daemons/old.json': JSON.stringify({ discoveryBranch: 'main' }) });

    await tick('2026-12-13T10:02:00Z');
    expect(state.groups).toEqual([]);
    expect(await tick('2026-12-13T10:05:10Z')).toEqual({ written: 0 });
  });

  describe('closed followup sweep', () => {
    const worker = () => ({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });
    const recordPath = (id: string) => path.join(followupsDirForTest(worker()), `${id}.json`);

    async function writePushedRecord(id: string, startedAt: string): Promise<void> {
      await fs.mkdir(followupsDirForTest(worker()), { recursive: true });
      const record = followupRecordForTest({ id, workspacePath: path.join(os.tmpdir(), `${id}-ws`), workBranch: `lump/l/${id}`, overrides: { startedAt } });
      await fs.writeFile(recordPath(id), JSON.stringify(record));
    }
    const closeRequestOf = async (id: string) => (JSON.parse(await fs.readFile(recordPath(id), 'utf8')) as { closeRequest?: { reason: string } }).closeRequest;

    it('requests close (branchDeleted) for a pushed record whose workBranch is gone, but not for one created after the ls-remote started', async () => {
      await writePushedRecord('le-gone0001', new Date(Date.now() - 60 * 60_000).toISOString());
      await writePushedRecord('le-fresh001', new Date(Date.now() + 60 * 60_000).toISOString());

      await tick('2026-12-13T10:02:00Z');

      expect(await closeRequestOf('le-gone0001')).toMatchObject({ reason: 'branchDeleted' });
      expect(await closeRequestOf('le-fresh001')).toBeUndefined();
    });

    it('a failed ls-remote closes nothing', async () => {
      await writePushedRecord('le-gone0001', new Date(Date.now() - 60 * 60_000).toISOString());
      execGit(`remote set-url origin ${JSON.stringify(path.join(os.tmpdir(), 'no-such-remote-for-tick'))}`, project.projectRoot);

      await tick('2026-12-13T10:02:00Z', 2_000);

      expect(await closeRequestOf('le-gone0001')).toBeUndefined();
    });
  });
});
