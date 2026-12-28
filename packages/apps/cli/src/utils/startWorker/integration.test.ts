import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { killFixtures, spawnWorkerProcessFixture, WORKER_PROCESS_FIXTURE } from '../../testing/workerProcessFixture';
import { CLI_VERSION } from '../cliVersion';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';
import { readWorkerState, writeWorkerState } from '../workerState';
import { startWorker } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

describe('startWorker', () => {
  let project: Project;
  let worker: { globalConfigFolderPath: string; projectName: string };
  const pids: number[] = [];

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'start-worker-' });
    worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    killFixtures([...pids.splice(0), ...(await supervisors()).map((holder) => holder.pid)]);
    await project.cleanup();
  });

  const supervisors = () => listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });

  function start(overrides: Partial<Parameters<typeof startWorker>[0]> = {}) {
    return startWorker({ projectRoot: project.projectRoot, ...worker, entryScript: WORKER_PROCESS_FIXTURE, lockWaitMs: 3_000, ...overrides });
  }

  it('no supervisor: launches one, state.json says running, and the returned pid holds the supervisor lock', async () => {
    const started = await start();
    expect(started).toEqual({ success: true, data: { status: 'started', pid: expect.any(Number) } });
    expect((await supervisors()).map((holder) => holder.pid)).toEqual([started.data.pid]);
    const state = await readWorkerState(worker);
    expect(state.data).toMatchObject({ version: 1, desired: 'running', projectRoot: project.projectRoot, cliVersion: CLI_VERSION });
    expect(state.data).not.toHaveProperty('maxParallelRun');
  });

  it('a live supervisor: alreadyRunning and nothing launched; a draining one goes on with desired running again', async () => {
    const live = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker, detached: true });
    pids.push(live.pid);
    await writeWorkerState({ ...worker, state: { version: 1, desired: 'stopped', projectRoot: project.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });

    const started = await start();

    expect(started).toEqual({ success: true, data: { status: 'alreadyRunning', pid: live.pid } });
    expect((await supervisors()).map((holder) => holder.pid)).toEqual([live.pid]);
    expect((await readWorkerState(worker)).data?.desired).toBe('running');
    expect(isProcessAlive(live.pid)).toBe(true);
  });

  it('a live supervisor: a start without options keeps the stored maxParallelRun, verbose and startedAt', async () => {
    const live = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker, detached: true });
    pids.push(live.pid);
    const startedAt = '2026-12-01T10:00:00.000Z';
    await writeWorkerState({ ...worker, state: { version: 1, desired: 'running', projectRoot: project.projectRoot, maxParallelRun: 4, verbose: true, startedAt, cliVersion: CLI_VERSION } });

    const started = await start();

    expect(started).toEqual({ success: true, data: { status: 'alreadyRunning', pid: live.pid } });
    expect((await readWorkerState(worker)).data).toMatchObject({ desired: 'running', maxParallelRun: 4, verbose: true, startedAt });
  });

  it('a live supervisor: keeps the stored maxParallelRun, verbose and startedAt, whatever this start passes', async () => {
    await start({ maxParallelRun: 3, verbose: true });
    const before = (await readWorkerState(worker)).data;

    const plain = await start();
    const other = await start({ maxParallelRun: 5 });

    expect(plain.data).toMatchObject({ status: 'alreadyRunning' });
    expect(other.data).toMatchObject({ status: 'alreadyRunning' });
    expect((await readWorkerState(worker)).data).toEqual(before);
  });

  it('two startWorker calls at once leave at most one supervisor, and exactly one after a third', async () => {
    const both = await Promise.all([start(), start()]);
    expect(both.every((result) => result.success)).toBe(true);
    expect((await supervisors()).length).toBeLessThanOrEqual(1);
    const third = await start();
    expect(third.success).toBe(true);
    const holders = await supervisors();
    expect(holders).toHaveLength(1);
    expect(third.data).toMatchObject({ pid: holders[0]!.pid });
    // Two supervisors started together may both exit: each start then waits its
    // lock wait (3 s here) and launches one more, so the default 5 s is too short.
  }, 20_000);

  it('stores maxParallelRun 3 when given, and nothing when started again without it', async () => {
    await start({ maxParallelRun: 3 });
    expect((await readWorkerState(worker)).data?.maxParallelRun).toBe(3);
    killFixtures((await supervisors()).map((holder) => holder.pid));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await start();
    expect((await readWorkerState(worker)).data).not.toHaveProperty('maxParallelRun');
  });

  it('a git below 2.33 (stubbed git --version) fails naming both versions and launches nothing', async () => {
    const binDir = path.join(project.projectRoot, '..', `stub-git-${process.pid}`);
    await fs.mkdir(binDir, { recursive: true });
    await fs.writeFile(path.join(binDir, 'git'), '#!/bin/sh\necho "git version 2.31.1"\n', { mode: 0o755 });
    try {
      const started = await start({ env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` } });
      expect(started.success).toBe(false);
      expect(started.data).toContain('2.31.1');
      expect(started.data).toContain('2.33.0');
      expect(await supervisors()).toEqual([]);
      expect((await readWorkerState(worker)).data).toBeUndefined();
    } finally {
      await fs.rm(binDir, { recursive: true, force: true });
    }
  });

  it('a live 0.11 supervisor: a Failure naming lumpcode stop, nothing launched', async () => {
    const legacy = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker, legacy: 'supervisor', detached: true });
    pids.push(legacy.pid);
    const started = await start();
    expect(started.success).toBe(false);
    expect(started.data).toContain('lumpcode stop');
    expect(started.data).toContain(String(legacy.pid));
    expect(await supervisors()).toEqual([]);
    expect((await readWorkerState(worker)).data).toBeUndefined();
  });

  it('no lock holder after the second launch (a supervisor that exits at once): a Failure naming worker.log', async () => {
    const started = await start({ lockWaitMs: 500, env: { ...process.env, WORKER_FIXTURE_MODE: 'exit' } });
    expect(started.success).toBe(false);
    expect(started.data).toContain(workerLogFilePath(worker));
  });

  it('removes stale 0.11 files (dead pids) before launching', async () => {
    const daemonsDir = path.join(worker.globalConfigFolderPath, 'daemons');
    await fs.mkdir(daemonsDir, { recursive: true });
    const stale = [
      path.join(daemonsDir, `${EXECUTOR_TEST_PROJECT}.global.daemon.pid`),
      path.join(daemonsDir, `${EXECUTOR_TEST_PROJECT}.global.daemon.meta.json`),
      path.join(daemonsDir, `${EXECUTOR_TEST_PROJECT}.global.daemon.desired.json`),
      path.join(worker.globalConfigFolderPath, 'supervisor', `${worker.projectName}.pid`),
      path.join(worker.globalConfigFolderPath, 'supervisor', `${worker.projectName}.meta.json`),
    ];
    const otherProject = path.join(daemonsDir, 'another-project.global.daemon.pid');
    for (const file of [...stale, otherProject]) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, file.endsWith('.pid') ? '999999999' : '{}');
    }

    const started = await start();

    expect(started.success).toBe(true);
    for (const file of stale) expect(await fs.access(file).then(() => true, () => false)).toBe(false);
    expect(await fs.access(otherProject).then(() => true, () => false)).toBe(true);
  });
});
