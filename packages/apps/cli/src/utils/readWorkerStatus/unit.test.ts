import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { killFixtures, spawnWorkerProcessFixture } from '../../testing/workerProcessFixture';
import { fixtureDueItem, fixtureLumpExecution } from '../../testing/workerQueueFixtures';
import { CLI_VERSION } from '../cliVersion';
import { openExecutionQueue } from '../executionQueue';
import { countWorkerRunningLumpExecutions } from '../orchestratorDispatcher';
import type { OrchestratorStatus } from '../orchestratorStatus';
import { openDueQueue } from '../orchestratorTick';
import { readProcessStartId } from '../processStartId';
import { orchestratorStatusPath } from '../workerPaths';
import { writeWorkerState } from '../workerState';
import { writeJsonFile } from '../writeJsonFile';
import { NO_GROUP_MESSAGE, readWorkerStatus, WORKER_SHOULD_RUN_MESSAGE } from './main';

const projectName = 'status-project';

describe('readWorkerStatus', () => {
  let globalConfigFolderPath: string;
  const pids: number[] = [];
  const worker = () => ({ globalConfigFolderPath, projectName });
  const read = (localConfig = {}) => readWorkerStatus({ ...worker(), localConfig });
  const writeDesired = (desired: 'running' | 'stopped', extra: { maxParallelRun?: number } = {}) =>
    writeWorkerState({ ...worker(), state: { version: 1, desired, projectRoot: '/repo', startedAt: new Date().toISOString(), cliVersion: CLI_VERSION, ...extra } });
  const writeOrchestratorStatus = (status: Partial<OrchestratorStatus>) =>
    writeJsonFile({
      filePath: orchestratorStatusPath(worker()),
      data: { version: 1, updatedAt: '2026-12-16T10:00:00.000Z', watchedBranches: [], discoveryWorktreeSlots: [], groups: [], ...status },
      mkdir: true,
    });

  /** A live process owning a running/ file of the execution queue. */
  async function runningLumpExecution(id: string, input: { worker: boolean }) {
    const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    child.unref();
    pids.push(child.pid!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await openExecutionQueue(worker()).enqueueClaimed(fixtureLumpExecution(id, input), { pid: child.pid!, startId: (await readProcessStartId(child.pid!)) ?? 'x' });
    return child.pid!;
  }

  beforeEach(async () => {
    globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-worker-status-'));
  });

  afterEach(async () => {
    killFixtures(pids.splice(0));
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
  });

  it('with no worker folder: stopped, both processes down, empty queues, no note', async () => {
    const status = await read();
    expect(status).toMatchObject({
      version: 1,
      projectName,
      state: 'stopped',
      notes: [],
      processes: { supervisor: { up: false }, orchestrator: { up: false } },
      capacity: { running: 0, queued: 0, maxParallelRun: 1, runLumpExecutions: 0 },
      groups: [],
      dueQueue: { queued: [], running: [] },
      executionQueue: { queued: [], running: [] },
    });
    expect(status).not.toHaveProperty('desired');
  });

  it('processes up: pid, start id and CLI version from their locks; running, or draining once desired is stopped', async () => {
    await writeDesired('running');
    const supervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker() });
    const orchestrator = await spawnWorkerProcessFixture({ process: 'orchestrator', ...worker() });
    pids.push(supervisor.pid, orchestrator.pid);

    const running = await read();
    expect(running.state).toBe('running');
    expect(running.processes.supervisor).toMatchObject({ up: true, pid: supervisor.pid, startId: supervisor.startId, cliVersion: 'fixture' });
    expect(running.processes.orchestrator).toMatchObject({ up: true, pid: orchestrator.pid });

    await writeDesired('stopped');
    expect((await read()).state).toBe('draining');
  });

  it('desired running with no supervisor: says the worker should run but does not, first', async () => {
    await writeDesired('running');
    await writeOrchestratorStatus({ groups: [] });
    const status = await read();
    expect(status.state).toBe('shouldRunButDoesNot');
    expect(status.notes[0]).toBe(WORKER_SHOULD_RUN_MESSAGE);
    expect(status.processes.supervisor).toEqual({ up: false });
  });

  it('capacity counts the worker LumpExecutions against maxParallelRun; run LumpExecutions are listed apart', async () => {
    await writeDesired('running', { maxParallelRun: 3 });
    const workerPid = await runningLumpExecution('le-worker0000000001', { worker: true });
    const runPid = await runningLumpExecution('le-manual0000000001', { worker: false });
    await openExecutionQueue(worker()).enqueue(fixtureLumpExecution('le-queued0000000001', { worker: true }));

    const status = await read({ maxParallelRun: 8 });

    expect(status.capacity).toEqual({ running: 1, queued: 1, maxParallelRun: 3, runLumpExecutions: 1 });
    const running = status.executionQueue.running;
    expect(running.find((item) => item.id === 'le-worker0000000001')).toMatchObject({
      origin: 'worker',
      pid: workerPid,
      ownerAlive: true,
      lumpName: 'alpha',
      contextNames: ['ctx-le-worker0000000001'],
      branch: 'lump/alpha/worker00',
      discoveryBranch: 'main',
      groupId: 'g',
      startedAt: expect.any(String),
    });
    expect(running.find((item) => item.id === 'le-manual0000000001')).toMatchObject({ origin: 'run', pid: runPid, trigger: 'run' });
  });

  it('maxParallelRun falls back to local.json when state.json stores none', async () => {
    await writeDesired('running');
    expect((await read({ maxParallelRun: 4 })).capacity.maxParallelRun).toBe(4);
  });

  it('groups with their state (invalidFile, duplicateId), watched branches and slots held or free with their last move error', async () => {
    const cron = { expression: '*/5 * * * *', timezone: 'UTC' };
    await writeOrchestratorStatus({
      watchedBranches: [{ branch: 'main', remoteSha: 'aaa' }, { branch: 'release/1', remoteSha: 'bbb' }],
      groups: [
        { id: 'global', discoveryBranch: 'main', cron, state: 'ok', nextFireAt: '2026-12-16T10:05:00.000Z', lastFiredAt: '2026-12-16T10:00:00.000Z' },
        { id: 'broken', discoveryBranch: 'main', cron, state: 'invalidFile', error: 'cron: invalid' },
        { id: 'twice', discoveryBranch: 'release/1', cron, state: 'duplicateId', error: 'also on main' },
      ],
      discoveryWorktreeSlots: [
        { index: 0, branch: 'main', refreshedSha: 'aaa', held: false },
        { index: 1, branch: 'release/1', held: true, lastMoveError: { branch: 'release/1', at: '2026-12-16T10:00:00.000Z', error: 'refreshCommand failed' } },
      ],
    });

    const status = await read();

    expect(status.orchestratorStatusAt).toBe('2026-12-16T10:00:00.000Z');
    expect(status.groups.map((group) => [group.id, group.state])).toEqual([['global', 'ok'], ['broken', 'invalidFile'], ['twice', 'duplicateId']]);
    expect(status.watchedBranches).toEqual([{ branch: 'main', remoteSha: 'aaa' }, { branch: 'release/1', remoteSha: 'bbb' }]);
    expect(status.discoveryWorktreeSlots[0]).toMatchObject({ index: 0, held: false, refreshedSha: 'aaa' });
    expect(status.discoveryWorktreeSlots[1]).toMatchObject({ index: 1, held: true, lastMoveError: { error: 'refreshCommand failed' } });
    expect(status.notes).not.toContain(NO_GROUP_MESSAGE);
  });

  it('no group: says only lumpcode run starts work', async () => {
    await writeOrchestratorStatus({ groups: [] });
    expect((await read()).notes).toEqual([NO_GROUP_MESSAGE]);
  });

  it.skip('forwards health; a failing git check and each failing agent add a note after the should-run one', async () => {
    await writeDesired('running');
    const health = {
      git: {
        status: 'error' as const,
        read: { status: 'ok' as const, checkedAt: '2026-12-16T10:00:30.000Z', lastOkAt: '2026-12-16T10:00:30.000Z' },
        write: { status: 'error' as const, checkedAt: '2026-12-16T10:00:30.000Z', lastOkAt: '2026-12-16T09:55:00.000Z', error: 'Permission denied (publickey).' },
      },
      agents: [
        { command: 'claude', status: 'ok' as const, checkedAt: '2026-12-16T10:00:00.000Z' },
        { command: 'codex', status: 'error' as const, checkedAt: '2026-12-16T10:00:00.000Z', message: 'not logged in' },
      ],
    };
    await writeOrchestratorStatus({ groups: [{ id: 'g', discoveryBranch: 'main', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok' }], health });

    const status = await read();

    expect(status.health).toEqual(health);
    expect(status.notes).toEqual([WORKER_SHOULD_RUN_MESSAGE, 'git write check failed: Permission denied (publickey).', 'agent codex check failed: not logged in']);
  });

  it.skip('a failing read check is the git note; health is absent when the orchestrator recorded none', async () => {
    const failedRead = { status: 'error' as const, checkedAt: '2026-12-16T10:00:30.000Z', error: 'Could not resolve host: example.com' };
    await writeOrchestratorStatus({ groups: [{ id: 'g', discoveryBranch: 'main', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok' }], health: { git: { status: 'error', read: failedRead }, agents: [] } });
    expect((await read()).notes).toEqual(['git read check failed: Could not resolve host: example.com']);

    await writeOrchestratorStatus({ groups: [] });
    expect((await read()).health).toBeUndefined();
  });

  it('queued due items and LumpExecutions carry their position, oldest first', async () => {
    const due = openDueQueue(worker());
    await due.enqueue(fixtureDueItem('cron-g-20261216T1005Z-0', { dueAt: '2026-12-16T10:05:00.000Z' }));
    await due.enqueue(fixtureDueItem('cron-g-20261216T1000Z-1', { dueAt: '2026-12-16T10:00:00.000Z', cyclePosition: 1 }));
    await due.enqueue(fixtureDueItem('cron-g-20261216T1000Z-0', { dueAt: '2026-12-16T10:00:00.000Z', cyclePosition: 0 }));
    const queue = openExecutionQueue(worker());
    await queue.enqueue(fixtureLumpExecution('le-second000000000', { worker: true, createdAt: '2026-12-16T10:02:00.000Z' }));
    await queue.enqueue(fixtureLumpExecution('le-first0000000000', { worker: true, createdAt: '2026-12-16T10:01:00.000Z' }));

    const status = await read();

    expect(status.dueQueue.queued.map((item) => [item.position, item.id])).toEqual([
      [1, 'cron-g-20261216T1000Z-0'],
      [2, 'cron-g-20261216T1000Z-1'],
      [3, 'cron-g-20261216T1005Z-0'],
    ]);
    expect(status.executionQueue.queued.map((item) => [item.position, item.id])).toEqual([
      [1, 'le-first0000000000'],
      [2, 'le-second000000000'],
    ]);
  });

  it('a running/ file whose owner is dead is shown with ownerAlive false and not counted', async () => {
    await openExecutionQueue(worker()).enqueueClaimed(fixtureLumpExecution('le-orphan000000000', { worker: true }), { pid: 999_999, startId: 'x' });
    const status = await read();
    expect(status.executionQueue.running[0]).toMatchObject({ id: 'le-orphan000000000', ownerAlive: false });
    expect(status.capacity.running).toBe(0);
  });

  it('an orphan adopted by a live recoverer is not counted as a running executor', async () => {
    const queue = openExecutionQueue(worker());
    await queue.enqueueClaimed(fixtureLumpExecution('le-adopted00000000', { worker: true }), { pid: 999_999, startId: 'x' });
    let adopted!: () => void;
    const inPolicy = new Promise<void>((resolve) => (adopted = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // This test process is the live recoverer while the policy waits.
    const recovery = queue.recoverOrphans(async () => {
      adopted();
      await released;
      return { requeue: true };
    });
    await inPolicy;

    try {
      const status = await read();
      expect(status.executionQueue.running[0]).toMatchObject({ id: 'le-adopted00000000', ownerAlive: true, orphan: true });
      expect(status.capacity.running).toBe(0);
      expect((await countWorkerRunningLumpExecutions(queue)).count).toBe(0);
    } finally {
      release();
      await recovery;
    }
  });
});
