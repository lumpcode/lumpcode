import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createWorkerCommandTestProject, expectSuccess } from '../../testing';
import { killFixtures, spawnWorkerProcessFixture } from '../../testing/workerProcessFixture';
import { fixtureDueItem, fixtureLumpExecution } from '../../testing/workerQueueFixtures';
import { removeTempTestDirs, writeJsonFile } from '../../utils';
import { CLI_VERSION } from '../../utils/cliVersion';
import { openExecutionQueue } from '../../utils/executionQueue';
import { openDueQueue } from '../../utils/orchestratorTick';
import { orchestratorStatusPath } from '../../utils/workerPaths';
import { writeWorkerState } from '../../utils/workerState';
import { command } from './main';

describe('worker-status command', () => {
  let projectRoot: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;
  const projectName = 'worker-status-project';
  const pids: number[] = [];

  beforeEach(async () => {
    ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-worker-status-', projectName }));
  });

  afterEach(async () => {
    killFixtures(pids.splice(0));
    await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
  });

  const worker = () => ({ globalConfigFolderPath, projectName });
  const status = (options: Record<string, unknown> = {}) =>
    command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath })({ options, arguments: {} });
  const writeDesired = (desired: 'running' | 'stopped') =>
    writeWorkerState({ ...worker(), state: { version: 1, desired, projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION, maxParallelRun: 2 } });

  it('prints the sections; --json carries the worker-status shape in data', async () => {
    await writeDesired('running');
    const supervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker() });
    pids.push(supervisor.pid);
    await writeJsonFile({
      filePath: orchestratorStatusPath(worker()),
      mkdir: true,
      data: {
        version: 1,
        updatedAt: new Date().toISOString(),
        watchedBranches: [{ branch: 'main', remoteSha: '0123456789abcdef' }],
        discoveryWorktreeSlots: [{ index: 0, branch: 'main', refreshedSha: '0123456789abcdef', held: false }],
        groups: [
          { id: 'global', discoveryBranch: 'main', cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok' },
          { id: 'default', discoveryBranch: 'main', implicit: true, cron: { expression: '*/5 * * * *', timezone: 'UTC' }, state: 'ok' },
        ],
      },
    });
    await openDueQueue(worker()).enqueue(fixtureDueItem('cron-global-20261216T100000Z-0', { dueAt: '2026-12-16T10:00:00.000Z', groupId: 'global' }));
    await openExecutionQueue(worker()).enqueue(fixtureLumpExecution('le-queued0000000001', { worker: true }));

    const human = await status();

    expectSuccess(human);
    const text = human.data.messages.join('\n');
    expect(human.data.messages[0]).toBe(`Worker of "${projectName}": running (desired: running)`);
    for (const section of ['Process: up', 'Capacity: 0 / 2 worker run(s) active, 1 queued', 'Groups', 'Watched branches', 'Discovery worktrees', 'Waiting to plan', 'Runs']) {
      expect(text).toContain(section);
    }
    expect(text).toContain(`Process: up (pid ${supervisor.pid}`);
    expect(text).toContain('restarting scheduler');
    expect(text).not.toContain('supervisor');
    expect(text).not.toContain('orchestrator');
    expect(text).not.toContain('LumpExecution');
    expect(text).toContain('global (on main) */5 * * * * UTC: ok');
    expect(text).toContain('default (on main, implicit) */5 * * * * UTC: ok');
    expect(text).toContain('0 (main worktree): main at 0123456789ab, free');
    expect(text).toContain('1. cron-global-20261216T100000Z-0 alpha [group global]');
    expect(text).toContain('1. le-queued0000000001 alpha (ctx-le-queued0000000001) on main -> lump/alpha/queued00');

    const json = await status({ json: true });
    if (!json.success) throw new Error('unreachable');
    expect(json.data.data).toMatchObject({
      version: 1,
      projectName,
      state: 'running',
      processes: { supervisor: { up: true, pid: supervisor.pid }, orchestrator: { up: false } },
      capacity: { running: 0, queued: 1, maxParallelRun: 2, runLumpExecutions: 0 },
      groups: [{ id: 'global' }, { id: 'default', implicit: true }],
      dueQueue: { queued: [{ id: 'cron-global-20261216T100000Z-0', position: 1 }] },
      executionQueue: { queued: [{ id: 'le-queued0000000001', position: 1 }] },
    });
  });

  it('with the worker stopped it still prints the queues', async () => {
    await writeDesired('stopped');
    await openExecutionQueue(worker()).enqueue(fixtureLumpExecution('le-left0000000000', { worker: true }));

    const result = await status();

    if (!result.success) throw new Error('unreachable');
    expect(result.data.messages[0]).toContain(': stopped');
    expect(result.data.messages.join('\n')).toContain('1. le-left0000000000 alpha');
  });

  it('desired running with a killed supervisor: the first line says the worker should run but does not, and no supervisor appears', async () => {
    await writeDesired('running');
    const supervisor = await spawnWorkerProcessFixture({ process: 'supervisor', ...worker() });
    process.kill(supervisor.pid, 'SIGKILL');
    await supervisor.exited;

    const result = await status({ json: true });

    if (!result.success) throw new Error('unreachable');
    expect(result.data.messages[0]).toBe('the worker should run but does not: run `lumpcode start`');
    expect(result.data.messages.join('\n')).toContain('Process: down');
    expect(result.data.data).toMatchObject({ state: 'shouldRunButDoesNot', processes: { supervisor: { up: false } } });
  });

  it('fails outside a Lumpcode project', async () => {
    const result = await command.handlerMaker({ projectRoot: globalConfigFolderPath, localConfigFolderPath: `${globalConfigFolderPath}/.lumpcode`, globalConfigFolderPath })({
      options: {},
      arguments: {},
    });
    expect(result.success).toBe(false);
  });
});
