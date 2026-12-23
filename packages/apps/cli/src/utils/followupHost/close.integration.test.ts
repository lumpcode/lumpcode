import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import {
  createFollowupHostProject,
  type FollowupHostModuleForTest,
  type FollowupHostProject,
  loadFollowupHostModule,
} from '../../testing/followupHostProject';
import { addLockedExecutionWorktree } from '../executionWorktree';
import { pollUntil } from '../pollUntil';
import { readProcessStartId } from '../processStartId';
import { workerLocksDirPath } from '../workerPaths';

const ID = 'le-close0001';
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/**
 * A stand-in host process in its own group: writes `ready`, records SIGUSR1 in `usr1`, and
 * starts a `sleep` grandchild in its group whose pid goes to `grandchild`.
 */
function spawnOwner(filesDir: string): ChildProcess {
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

function spawnCallGroup(): ChildProcess {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  child.unref();
  return child;
}

const waitDead = async (pid: number) =>
  (await pollUntil({ timeoutMs: 5_000, intervalMs: 20, poll: () => !isProcessAlive(pid) })) === true;

// followup-host: unskip in the impl stage.
describePosix.skip('followup close helpers', () => {
  let p: FollowupHostProject;
  let mod: FollowupHostModuleForTest;
  const groups: number[] = [];

  beforeEach(async () => {
    mod = await loadFollowupHostModule();
    p = await createFollowupHostProject({ prefix: 'followup-close-' });
    await p.writeLumpWithFollowup('  async followup() {},');
  });

  afterEach(async () => {
    for (const pgid of groups.splice(0)) {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {
        // gone
      }
    }
    await p.cleanup();
  });

  async function startOwner() {
    const child = spawnOwner(p.filesDir);
    groups.push(child.pid!);
    await pollUntil({ timeoutMs: 10_000, intervalMs: 20, timeoutError: 'owner never ready', poll: async () => ((await p.hasMarker('ready')) ? true : undefined) });
    const startId = (await readProcessStartId(child.pid!))!;
    const grandchild = Number(await fs.readFile(p.marker('grandchild'), 'utf8'));
    return { pid: child.pid!, startId, grandchild };
  }

  describe('requestFollowupClose', () => {
    it('writes closeRequest and sends SIGUSR1 to a live owner', async () => {
      const owner = await startOwner();
      await p.writeRecord(ID, { owner: { pid: owner.pid, startId: owner.startId, detached: true } });

      await mod.requestFollowupClose({ ...p.worker, id: ID, reason: 'merged' });

      expect((await p.readRecord(ID))?.closeRequest).toEqual({ reason: 'merged', requestedAt: expect.any(String) });
      await pollUntil({ timeoutMs: 5_000, intervalMs: 20, timeoutError: 'no SIGUSR1', poll: async () => ((await p.hasMarker('usr1')) ? true : undefined) });
      expect(isProcessAlive(owner.pid)).toBe(true);
    });

    it('keeps an existing closeRequest (first reason wins)', async () => {
      await p.writeRecord(ID);
      await mod.requestFollowupClose({ ...p.worker, id: ID, reason: 'branchDeleted' });
      const first = (await p.readRecord(ID))?.closeRequest;

      await mod.requestFollowupClose({ ...p.worker, id: ID, reason: 'closed' });

      expect((await p.readRecord(ID))?.closeRequest).toEqual(first);
      expect(first).toMatchObject({ reason: 'branchDeleted' });
    });

    it('signals nobody when the owner pid was reused (start id differs)', async () => {
      const owner = await startOwner();
      await p.writeRecord(ID, { owner: { pid: owner.pid, startId: 'not-its-start-id', detached: true } });

      await mod.requestFollowupClose({ ...p.worker, id: ID, reason: 'closed' });

      expect((await p.readRecord(ID))?.closeRequest).toMatchObject({ reason: 'closed' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await p.hasMarker('usr1')).toBe(false);
    });
  });

  describe('forceCloseFollowup', () => {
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

    it('kills a detached owner\'s whole group and the tracked calls, clears its host lock file, then cleans up and removes the record', async () => {
      const owner = await startOwner();
      const call = spawnCallGroup();
      groups.push(call.pid!);
      const callStartId = (await readProcessStartId(call.pid!))!;
      await lockedWorktree();
      await p.writeRecord(ID, {
        owner: { pid: owner.pid, startId: owner.startId, detached: true },
        calls: [{ pgid: call.pid!, startId: callStartId }],
      });
      const hostLockDir = workerLocksDirPath({ ...p.worker, name: `followupHosts/${ID}` });
      await fs.mkdir(hostLockDir, { recursive: true });
      await fs.writeFile(path.join(hostLockDir, `${owner.pid}.${owner.startId}.tok.lock`), '{}');

      await mod.forceCloseFollowup({ ...p.worker, projectRoot: p.projectRoot, id: ID, logger: createSpyLogger() });

      expect(await waitDead(owner.pid)).toBe(true);
      expect(await waitDead(owner.grandchild)).toBe(true);
      expect(await waitDead(call.pid!)).toBe(true);
      expect(await p.readRecord(ID)).toBeUndefined();
      expect(existsSync(p.workspacePath)).toBe(false);
      expect(existsSync(hostLockDir) ? (await fs.readdir(hostLockDir)).filter((f) => f.endsWith('.lock')) : []).toEqual([]);
    });

    it('kills only the owner pid, never its group, when owner.detached is not true', async () => {
      const owner = await startOwner();
      await p.writeRecord(ID, { owner: { pid: owner.pid, startId: owner.startId, detached: false } });

      await mod.forceCloseFollowup({ ...p.worker, projectRoot: p.projectRoot, id: ID, logger: createSpyLogger() });

      expect(await waitDead(owner.pid)).toBe(true);
      expect(isProcessAlive(owner.grandchild)).toBe(true);
      expect(await p.readRecord(ID)).toBeUndefined();
    });

    it('converges with a dead owner and no worktree', async () => {
      await p.writeRecord(ID);
      await mod.forceCloseFollowup({ ...p.worker, projectRoot: p.projectRoot, id: ID, logger: createSpyLogger() });
      expect(await p.readRecord(ID)).toBeUndefined();
    });
  });
});
