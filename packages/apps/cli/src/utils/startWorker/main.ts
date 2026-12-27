import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { WORKER_START_LOCK_WAIT_MS } from '../../consts';
import { assertMinimumGitVersion } from '../assertMinimumGitVersion';
import { CLI_VERSION } from '../cliVersion';
import { spawnInternalEntry, type SupervisorEntryInput } from '../internalEntry';
import { legacyProcessLabel, listLegacyDaemonProcesses, removeStaleLegacyDaemonFiles } from '../legacyDaemonProcesses';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';
import { readWorkerState, type WorkerState, writeWorkerState } from '../workerState';

/** Upper bound of the random delay before the second launch. */
const RELAUNCH_JITTER_MS = 1_000;

export type StartWorkerOutput = { status: 'started' | 'alreadyRunning'; pid: number };

/** Spawns one detached supervisor (the `supervisor` internal entry, output appended to `worker.log`); it may exit at once when another holds the lock. */
export function launchSupervisorProcess(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  entryScript?: string;
  env?: NodeJS.ProcessEnv;
}): number | undefined {
  const entryInput: SupervisorEntryInput = { projectRoot: input.projectRoot, globalConfigFolderPath: input.globalConfigFolderPath };
  const child = spawnInternalEntry({
    entry: 'supervisor',
    input: entryInput,
    detached: true,
    cwd: input.projectRoot,
    logPath: workerLogFilePath({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName }),
    ...(input.entryScript ? { entryScript: input.entryScript } : {}),
    ...(input.env ? { env: input.env } : {}),
  });
  child.on('error', () => undefined);
  return child.pid;
}

async function waitForSupervisor(input: { globalConfigFolderPath: string; projectName: string; waitMs: number }): Promise<number | undefined> {
  const deadline = Date.now() + input.waitMs;
  for (;;) {
    const [holder] = await listLiveWorkerProcessLockHolders({ ...input, process: 'supervisor' });
    if (holder) return holder.pid;
    if (Date.now() >= deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * The only way the worker is launched, by `start`, `restart` and an accepted
 * `setup`: checks git (2.33), refuses while a 0.11 daemon or supervisor is alive (naming
 * `lumpcode stop`) and removes dead 0.11 files, writes `state.json` (`desired: running`), then
 * launches the supervisor detached (the `supervisor` internal entry, output appended to
 * `worker.log`) unless one already holds its lock ("already running": only `desired` is written,
 * which cancels a drain, and the stored `maxParallelRun` and `verbose` stay). It reports
 * `started` only once a supervisor holds its lock: two supervisors started together may both exit, so with no holder after `WORKER_START_LOCK_WAIT_MS` it launches
 * one more, and fails naming `worker.log` when that one does not hold it either.
 */
export async function startWorker(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  /** Stored only when given: without it, `local.json` applies. */
  maxParallelRun?: number;
  verbose?: boolean;
  logger?: Logger;
  /** Tests: the script `spawnInternalEntry` runs (default the CLI bundle), the lock wait, the env (a stubbed git). */
  entryScript?: string;
  lockWaitMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<Success<StartWorkerOutput> | Failure<string>> {
  const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
  const worker = { globalConfigFolderPath, projectName };

  const git = await assertMinimumGitVersion(input.env ? { env: input.env } : {});
  if (!git.success) return git;

  const live = (await listLegacyDaemonProcesses(worker)).filter((legacy) => legacy.pid !== undefined);
  if (live.length > 0) {
    return failure(
      `Lumpcode 0.11 processes still run for "${projectName}": ${live.map(legacyProcessLabel).join(', ')}. Run \`lumpcode stop\` first, then \`lumpcode start\`.`,
    );
  }
  await removeStaleLegacyDaemonFiles({ ...worker, ...(logger ? { logger } : {}) });

  const ownState: WorkerState = {
    version: 1,
    desired: 'running',
    projectRoot,
    ...(input.maxParallelRun !== undefined ? { maxParallelRun: input.maxParallelRun } : {}),
    ...(input.verbose ? { verbose: true } : {}),
    startedAt: new Date().toISOString(),
    cliVersion: CLI_VERSION,
  };
  // A running worker keeps its stored options: only `desired` changes (it cancels a drain).
  const stored = await readWorkerState(worker);
  const [liveBefore] = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
  const kept = liveBefore && stored.success && stored.data ? { ...stored.data, desired: 'running' as const } : undefined;
  await writeWorkerState({ ...worker, state: kept ?? ownState });

  const [running] = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
  if (running) return success<StartWorkerOutput>({ status: 'alreadyRunning', pid: running.pid });
  if (kept) await writeWorkerState({ ...worker, state: ownState });

  const launch = () => {
    const pid = launchSupervisorProcess({
      projectRoot,
      ...worker,
      ...(input.entryScript ? { entryScript: input.entryScript } : {}),
      ...(input.env ? { env: input.env } : {}),
    });
    logger?.verbose(`launched the supervisor (pid ${pid})`);
  };
  const waitMs = input.lockWaitMs ?? WORKER_START_LOCK_WAIT_MS;
  try {
    launch();
    let pid = await waitForSupervisor({ ...worker, waitMs });
    if (pid === undefined) {
      logger?.warn('no supervisor holds its lock after the launch: launching one more');
      // Two starts at once launch two supervisors that may both exit; without a
      // random delay their second launches meet again the same way.
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * RELAUNCH_JITTER_MS)));
      if ((pid = await waitForSupervisor({ ...worker, waitMs: 0 })) !== undefined) return success<StartWorkerOutput>({ status: 'started', pid });
      launch();
      pid = await waitForSupervisor({ ...worker, waitMs });
    }
    if (pid === undefined) {
      return failure(`The worker's supervisor did not start for "${projectName}": see ${workerLogFilePath(worker)}.`);
    }
    return success<StartWorkerOutput>({ status: 'started', pid });
  } catch (error) {
    return failure(`The worker's supervisor could not start: ${error instanceof Error ? error.message : String(error)}`);
  }
}
