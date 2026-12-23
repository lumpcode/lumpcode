import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { createOrchestratorProject } from '../../testing/orchestratorProject';
import { CLI_VERSION } from '../cliVersion';
import { readLiveOrchestratorPid } from '../launchOrchestrator';
import { pollUntil } from '../pollUntil';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { writeWorkerState } from '../workerState';
import { INTERNAL_ENTRY_ENV, runInternalEntry, spawnInternalEntry } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

function entryIo(input: unknown) {
  const errors: string[] = [];
  let resolveExit: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => (resolveExit = resolve));
  const signals = new EventEmitter();
  return {
    errors,
    exited,
    signals,
    io: {
      readInput: async () => JSON.stringify(input),
      exit: (code: number) => resolveExit(code),
      signals: signals as unknown as Pick<NodeJS.Process, 'on' | 'off'>,
      writeError: (text: string) => errors.push(text),
    },
  };
}

describe('internalEntry', () => {
  let project: Project | undefined;
  let tmp: string | undefined;

  afterEach(async () => {
    await project?.cleanup();
    project = undefined;
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it('spawnInternalEntry re-runs the bundle with LUMPCODE_INTERNAL_ENTRY and the JSON input on stdin', async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'internal-entry-'));
    const bundle = path.join(tmp, 'bundle.cjs');
    const out = path.join(tmp, 'out.json');
    await fs.writeFile(bundle, `let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ entry: process.env.${INTERNAL_ENTRY_ENV}, input: JSON.parse(data), argv: process.argv.slice(1) }));
});
`);
    const child = spawnInternalEntry({ entry: 'executor', input: { lumpExecutionId: 'le-x', projectRoot: '/p' }, entryScript: bundle });
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      entry: 'executor',
      input: { lumpExecutionId: 'le-x', projectRoot: '/p' },
      argv: [bundle],
    });
  });

  it('a long-lived parent that spawns many children to a log file keeps no file open per child', async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'internal-entry-'));
    const bundle = path.join(tmp, 'bundle.cjs');
    await fs.writeFile(bundle, `console.log('child', process.pid);\n`);
    const logPath = path.join(tmp, 'worker.log');
    const openFiles = async () => (await fs.readdir('/dev/fd')).length;
    const before = await openFiles();

    for (let i = 0; i < 20; i++) {
      const child = spawnInternalEntry({ entry: 'executor', input: {}, entryScript: bundle, detached: true, logPath });
      await new Promise((resolve) => child.on('exit', resolve));
    }

    expect(await openFiles()).toBeLessThan(before + 5);
    expect(readFileSync(logPath, 'utf8').split('child').length - 1).toBe(20);
  });

  it('fails clearly on an unknown entry name', async () => {
    const run = entryIo({});
    await runInternalEntry({ name: 'nope', ...run.io });
    expect(await run.exited).toBe(2);
    expect(run.errors.join('')).toMatch(/unknown internal entry "nope" \(known: executor, branch-discovery, orchestrator, supervisor, session-deletion\)/);
  });

  // followup-host: unskip in the impl stage.
  it.skip('lists followup-host among the known entries', async () => {
    const run = entryIo({});
    await runInternalEntry({ name: 'nope', ...run.io });
    expect(await run.exited).toBe(2);
    expect(run.errors.join('')).toMatch(/known: .*\bfollowup-host\b/);
  });

  // followup-host: unskip in the impl stage.
  it.skip('the followup-host entry refuses input without followupId, projectRoot, globalConfigFolderPath and projectName (exit 2)', async () => {
    const run = entryIo({ projectRoot: '/p' });
    await runInternalEntry({ name: 'followup-host', ...run.io });
    expect(await run.exited).toBe(2);
    expect(run.errors.join('')).toContain('followup-host: input needs');
  });

  // followup-host: unskip in the impl stage.
  it.skip('the followup-host entry exits 0 when the followup record is absent (outcome absent)', async () => {
    project = await createExecutorProject({ prefix: 'internal-entry-followup-absent-' });
    const run = entryIo({
      followupId: 'le-absent01',
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
    });
    await runInternalEntry({ name: 'followup-host', ...run.io });
    expect(await run.exited).toBe(0);
  });

  it('a branch discovery child whose read never ends exits on its own deadline, with no parent to stop it', async () => {
    project = await createExecutorProject({ prefix: 'entry-read-deadline-' });
    await project.writeLump('stuck', `export default {
  contexts: () => new Promise(() => undefined),
  async workflow() {
    return { message: 'noop' };
  },
};
`);
    const run = entryIo({
      kind: 'discover',
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      slotWaitTimeoutMs: 5_000,
      readDeadlineMs: 300,
      discovery: { branch: 'main', lumps: [{ lumpName: 'stuck', triggers: ['run'] }] },
    });
    void runInternalEntry({ name: 'branch-discovery', ...run.io });
    expect(await run.exited).toBe(124);
    expect(run.errors.join('')).toContain('the read took more than 300 ms, exiting');
  }, 30_000);

  it('the orchestrator entry refuses a folder that is not a Lumpcode project', async () => {
    const run = entryIo({ projectRoot: '/nonexistent-lumpcode-project' });
    await runInternalEntry({ name: 'orchestrator', ...run.io });
    expect(await run.exited).toBe(2);
    expect(run.errors.join('')).toContain('orchestrator: Not a Lumpcode project root');
  });

  it('the executor entry exits non-zero at once for a LumpExecution id with no queued/ file, and clears the variable for its children', async () => {
    project = await createExecutorProject({ prefix: 'internal-entry-claim-' });
    process.env[INTERNAL_ENTRY_ENV] = 'executor';
    const run = entryIo({ lumpExecutionId: 'le-taken', projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath });

    await runInternalEntry({ name: 'executor', ...run.io });

    expect(await run.exited).toBe(1);
    expect(run.errors.join('')).toMatch(/claim failed/);
    expect(process.env[INTERNAL_ENTRY_ENV]).toBeUndefined();
    expect(await project.queue.list('done')).toEqual([]);
  });

  it('SIGTERM aborts the run: completed cancelled, exit 0', async () => {
    project = await createExecutorProject({ prefix: 'internal-entry-term-' });
    await project.writeLump('slow', `export default {
  contexts: [{ name: 'slow', variables: {} }],
  async workflow({ shell }) {
    await shell('sleep 30');
    return { message: 'slept' };
  },
};
`);
    await project.queue.enqueue(project.lumpExecution({ id: 'le-term0001', lumpName: 'slow', contextNames: ['slow'] }));
    const run = entryIo({ lumpExecutionId: 'le-term0001', projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath });

    const entry = runInternalEntry({ name: 'executor', ...run.io });
    const p = project;
    await pollUntil({
      timeoutMs: 60_000,
      intervalMs: 50,
      timeoutError: 'the agent call never started',
      poll: async () => (await p.queue.list('running'))[0]?.item.leftovers?.calls.length,
    });
    run.signals.emit('SIGTERM');
    await entry;

    expect(await run.exited).toBe(0);
    const [done] = await project.queue.list('done');
    expect(done?.item.result?.status).toBe('cancelled');
  }, 90_000);

  it.each(['stopped', 'none'] as const)('the supervisor entry exits at once (exit 0) with desired %s, holding no lock after', async (desired) => {
    project = await createExecutorProject({ prefix: 'internal-entry-supervisor-' });
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
    if (desired === 'stopped') {
      await writeWorkerState({ ...worker, state: { version: 1, desired, projectRoot: project.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION } });
    }
    const run = entryIo({ projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath });
    const startedAt = Date.now();
    await runInternalEntry({ name: 'supervisor', ...run.io });
    expect(await run.exited).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })).toEqual([]);
    expect(await readLiveOrchestratorPid(worker)).toBeUndefined();
  });

  it('the orchestrator entry stops on SIGHUP and releases its lock', async () => {
    const orchestrator = await createOrchestratorProject({ prefix: 'internal-entry-hup-' });
    try {
      await orchestrator.group('g', { discoveryBranch: 'main', cron: '0 0 1 1 *' });
      const worker = { globalConfigFolderPath: orchestrator.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
      const run = entryIo({ projectRoot: orchestrator.projectRoot, globalConfigFolderPath: orchestrator.globalConfigFolderPath });
      const entry = runInternalEntry({ name: 'orchestrator', ...run.io });
      await pollUntil({ timeoutMs: 30_000, intervalMs: 50, timeoutError: 'no orchestrator lock', poll: async () => (await readLiveOrchestratorPid(worker)) ?? undefined });
      run.signals.emit('SIGHUP');
      await entry;
      expect(await run.exited).toBe(0);
      expect(await readLiveOrchestratorPid(worker)).toBeUndefined();
    } finally {
      await orchestrator.cleanup();
    }
  }, 60_000);
});
