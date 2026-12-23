import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';

import { isProcessAlive, type SessionId } from '@lumpcode/core';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createFollowupHostProject, type FollowupHostProject } from '../../testing/followupHostProject';
import type { Command as CliCommand } from '../../types';
import type { CommandInputSchema } from '../../types/CommandInputSchema';
import { addCommand } from '../../utils/addCommand';
import { addLockedExecutionWorktree } from '../../utils/executionWorktree';
import { runFollowupHost } from '../../utils/followupHost';
import { openFollowupRegistry } from '../../utils/followupRegistry';
import { pollUntil } from '../../utils/pollUntil';
import { readOwnStartId, readProcessStartId } from '../../utils/processStartId';
import { openSessionRegistry } from '../../utils/sessionRegistry';
import { acquireFollowupHostLock } from '../../utils/workerLocks';
import { command as mainCommand } from './main';

const ID = 'le-fclose001';

type CloseStatus = 'closed' | 'closing' | 'forcedClosed';
type CloseOutput = { messages: string[]; data: { id: string; status: CloseStatus } };

/** A hung host stand-in in its own group: ignores SIGUSR1 (records it in `usr1`), never closes, keeps a `sleep` grandchild. */
function spawnHungHost(filesDir: string): ChildProcess {
  const script = `
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dir = ${JSON.stringify(filesDir)};
process.on('SIGUSR1', () => fs.writeFileSync(path.join(dir, 'usr1'), 'usr1'));
const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
fs.writeFileSync(path.join(dir, 'grandchild'), String(sleeper.pid));
fs.writeFileSync(path.join(dir, 'ready'), 'ready');
setInterval(() => undefined, 1000);
`;
  const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

const waitDead = async (pid: number) =>
  (await pollUntil({ timeoutMs: 5_000, intervalMs: 20, poll: () => !isProcessAlive(pid) })) === true;

/** A `followup` that registers an `onClose` writing its reason to `onClose` (after a short delay), then writes `started`. */
const followupWithOnClose = (p: FollowupHostProject) => `  async followup({ onClose }) {
    const fs = await import('node:fs');
    onClose(async ({ reason }) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      fs.writeFileSync(${JSON.stringify(p.marker('onClose'))}, reason);
    });
    fs.writeFileSync(${JSON.stringify(p.marker('started'))}, 'started');
  },`;

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('followup-close command (real git fixtures and hosts)', () => {
  let p: FollowupHostProject;
  let command: CliCommand;
  const groups: number[] = [];

  beforeEach(async () => {
    command = mainCommand;
    p = await createFollowupHostProject({ prefix: 'followup-close-cmd-' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const pgid of groups.splice(0)) {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {
        // gone
      }
    }
    await p.cleanup();
  });

  const injections = (followupCloseWaitMs?: number) => ({
    projectRoot: p.projectRoot,
    localConfigFolderPath: p.localConfigFolderPath,
    globalConfigFolderPath: p.globalConfigFolderPath,
    ...(followupCloseWaitMs !== undefined ? { followupCloseWaitMs } : {}),
    spawnFollowupHost: (spawnInput: { globalConfigFolderPath: string; projectName: string; followupId: string; projectRoot: string }) =>
      runFollowupHost({ ...spawnInput, logger: createSpyLogger() }).then((outcome) => (outcome === 'failed' ? 1 : 0)),
  });

  async function close(options: { force?: boolean; waitMs?: number } = {}): Promise<CloseOutput> {
    const result = await command.handlerMaker(injections(options.waitMs))({
      options: { json: true, ...(options.force ? { force: true } : {}) },
      arguments: { id: ID },
    });
    if (!result.success) throw new Error(result.data.messages.join('\n'));
    return result.data as CloseOutput;
  }

  const waitForMarker = (name: string) => pollUntil({
    timeoutMs: 60_000,
    intervalMs: 50,
    timeoutError: `never wrote ${name}`,
    poll: async () => ((await p.hasMarker(name)) ? true : undefined),
  });

  async function expectClosedAndCleaned(): Promise<void> {
    expect(await p.readRecord(ID)).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(false);
    expect(p.localBranches()).not.toContain(p.workBranch);
  }

  async function startHungHost() {
    const child = spawnHungHost(p.filesDir);
    groups.push(child.pid!);
    await waitForMarker('ready');
    return {
      pid: child.pid!,
      startId: (await readProcessStartId(child.pid!))!,
      grandchild: Number(await fs.readFile(p.marker('grandchild'), 'utf8')),
    };
  }

  async function lockedWorktree(): Promise<void> {
    const added = await addLockedExecutionWorktree({
      projectRoot: p.projectRoot,
      worktreePath: p.workspacePath,
      sha: 'HEAD',
      reason: { pid: 999_999, startId: 'dead', lumpExecutionId: ID },
      gitLock: { globalConfigFolderPath: p.globalConfigFolderPath, gitCwd: p.projectRoot, lumpName: 'fl', lockMode: 'wait', projectName: p.worker.projectName },
    });
    expect(added.success).toBe(true);
  }

  it('live host: SIGUSR1 reaches it, waits for onClose({ reason: "closed" }) and the cleanup, returns closed', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID);
    // The host runs in this process and listens on its real signals: requestFollowupClose's SIGUSR1 reaches it.
    const host = runFollowupHost({ ...p.worker, followupId: ID, projectRoot: p.projectRoot, logger: createSpyLogger(), closePollIntervalMs: 600_000 });
    await waitForMarker('started');
    expect((await p.readRecord(ID))?.owner).toMatchObject({ pid: process.pid, startId: await readOwnStartId() });

    const result = await close();

    expect(result.data).toEqual({ id: ID, status: 'closed' });
    expect(result.messages).toEqual([`Closed followup "${ID}".`]);
    expect(await fs.readFile(p.marker('onClose'), 'utf8')).toBe('closed');
    await expectClosedAndCleaned();
    expect(await host).toBe('closed');
  }, 90_000);

  it('hung live host past the wait: returns closing with closeRequest kept; --force then SIGKILLs it, skips onClose and removes worktree, sessions and record', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    const owner = await startHungHost();
    await lockedWorktree();
    await p.writeRecord(ID, { owner: { pid: owner.pid, startId: owner.startId } });
    const sessions = openSessionRegistry({ ...p.worker, logger: createSpyLogger() });
    await sessions.put({
      sessionId: 'coord-session' as SessionId,
      name: 'coordinator',
      lump: 'fl',
      context: 'a',
      command: 'claude-code',
      loadable: true,
      cwd: p.workspacePath,
      baseBranch: 'main',
      discoveryBranch: 'main',
      lifespan: 'context',
      owner: { pid: process.pid, startId: await readOwnStartId() },
      lastUsedAt: new Date().toISOString(),
    });

    const started = Date.now();
    const closing = await close({ waitMs: 500 });

    expect(closing.data).toEqual({ id: ID, status: 'closing' });
    expect(closing.messages).toEqual([`Close requested for followup "${ID}"; host is still finishing cleanup. Pass --force to stop immediately.`]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
    expect(await p.hasMarker('usr1')).toBe(true);
    expect((await p.readRecord(ID))?.closeRequest).toMatchObject({ reason: 'closed' });
    expect(isProcessAlive(owner.pid)).toBe(true);

    const forced = await close({ force: true });

    expect(forced.data).toEqual({ id: ID, status: 'forcedClosed' });
    expect(forced.messages).toEqual([`Force-closed followup "${ID}".`]);
    expect(await waitDead(owner.pid)).toBe(true);
    expect(await waitDead(owner.grandchild)).toBe(true);
    expect(await p.hasMarker('onClose')).toBe(false);
    expect(await p.readRecord(ID)).toBeUndefined();
    expect(existsSync(p.workspacePath)).toBe(false);
    expect((await sessions.list()).map((s) => s.sessionId)).toEqual([]);
  }, 90_000);

  it('dead host: runs runFollowupHost inline (onClose runs once the config loads), and --json through addCommand prints the result without exiting', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID);
    const stdout: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void stdout.push(String(line)));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const exit = vi.fn((code: number) => {
      throw new Error(`exit ${code}`);
    }) as unknown as (code: number) => never;
    const program = new Command();
    await addCommand(command.inputSchema as unknown as CommandInputSchema, command.handlerMaker(injections()), command.name, command.description, { exit })(program);

    await program.parseAsync(['followup-close', ID, '--json'], { from: 'user' });

    expect(exit).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0]!)).toEqual({ messages: [`Closed followup "${ID}".`], data: { id: ID, status: 'closed' } });
    expect(await fs.readFile(p.marker('onClose'), 'utf8')).toBe('closed');
    await expectClosedAndCleaned();
  }, 90_000);

  it('dormant host whose lump has no followup any more: closes inline without handlers and cleans up', async () => {
    await p.writeLumpWithFollowup(undefined);
    await lockedWorktree();
    await p.writeRecord(ID, { dormant: { since: new Date(0).toISOString(), discoverySha: 'old' } });

    const result = await close();

    expect(result.data).toEqual({ id: ID, status: 'closed' });
    expect(await p.hasMarker('onClose')).toBe(false);
    await expectClosedAndCleaned();
  }, 90_000);

  it('dead host whose origin/<discoveryBranch> is gone: still closes inline and cleans up', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID, { discoveryBranch: 'feature/gone' });

    const result = await close();

    expect(result.data).toEqual({ id: ID, status: 'closed' });
    await expectClosedAndCleaned();
  }, 90_000);

  it('dead host raced by a detached host that wins locks/followupHosts/<id>/: inline run is busy, so it waits instead of reporting closed early', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID);
    // The supervisor's detached host won the host lock right as closeRequest was written; it closes 800 ms later.
    const held = await acquireFollowupHostLock({ ...p.worker, id: ID });
    if (!held.success) throw new Error('expected the host lock');
    const registry = openFollowupRegistry({ ...p.worker });
    let removedAt = 0;
    const finish = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      removedAt = Date.now();
      await registry.remove(ID);
      await held.data();
    })();

    const result = await close({ waitMs: 20_000 });
    const resolvedAt = Date.now();
    await finish;

    expect(result.data).toEqual({ id: ID, status: 'closed' });
    expect(removedAt).toBeGreaterThan(0);
    expect(resolvedAt).toBeGreaterThanOrEqual(removedAt);
    // The winner closed it, not an inline run: no onClose ran in this process.
    expect(await p.hasMarker('onClose')).toBe(false);
  }, 90_000);

  it('a busy inline run whose winner dies without closing: retries inline within the same wait and closes', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID);
    // The winner crashes 300 ms in: its host lock frees, the record (with closeRequest) stays.
    const held = await acquireFollowupHostLock({ ...p.worker, id: ID });
    if (!held.success) throw new Error('expected the host lock');
    const crash = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await held.data();
    })();

    const started = Date.now();
    const result = await close({ waitMs: 20_000 });
    await crash;

    expect(result.data).toEqual({ id: ID, status: 'closed' });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(await fs.readFile(p.marker('onClose'), 'utf8')).toBe('closed');
    await expectClosedAndCleaned();
  }, 90_000);

  it('a busy inline run whose winner never finishes within the wait returns closing and keeps the record', async () => {
    await p.writeLumpWithFollowup(followupWithOnClose(p));
    await p.writeRecord(ID);
    const held = await acquireFollowupHostLock({ ...p.worker, id: ID });
    if (!held.success) throw new Error('expected the host lock');
    try {
      const result = await close({ waitMs: 500 });
      expect(result.data).toEqual({ id: ID, status: 'closing' });
      expect((await p.readRecord(ID))?.closeRequest).toMatchObject({ reason: 'closed' });
    } finally {
      await held.data();
    }
  }, 90_000);
});
