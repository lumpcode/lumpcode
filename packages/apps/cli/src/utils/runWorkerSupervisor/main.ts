import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import {
  DISCOVERY_SCAN_LOCK_HOLDER,
  ORCHESTRATOR_HEALTHY_AFTER_MS,
  ORCHESTRATOR_RESTART_BACKOFF_MAX_MS,
  ORCHESTRATOR_RESTART_BACKOFF_MS,
  SUPERVISOR_PASS_INTERVAL_MS,
  WORKER_PROCESS_EXIT_WAIT_MS,
  WORKER_RETENTION_INTERVAL_MS,
} from '../../consts';
import { assertMinimumGitVersion } from '../assertMinimumGitVersion';
import { type ExecutionQueue, openExecutionQueue } from '../executionQueue';
import { type LaunchedOrchestrator, launchOrchestrator } from '../launchOrchestrator';
import { recoverExecutionOrphans } from '../lumpExecutionPlanning';
import { recoverDueOrphans } from '../orchestratorPlanner';
import { openDueQueue } from '../orchestratorTick';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { launchSupervisorProcess } from '../startWorker';
import { acquireWorkerProcessLock, listLiveWorkerProcessLockHolders, stopWorkerProcesses } from '../workerLocks';
import { createWorkerLogLogger } from '../workerLog';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';
import { createDrain, createPassSchedule, runSupervisorLoop, runSupervisorPass } from './loopSteps';
import { createOrchestratorChild } from './orchestratorChild';
import { errorText, tee } from './supervisorLogger';
import { createWakeSignal } from './wakeSignal';

type Worker = { globalConfigFolderPath: string; projectName: string };

/** Launches one orchestrator (default `launchOrchestrator`: the `orchestrator` internal entry, a child of the supervisor). */
export type OrchestratorLauncher = (input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
}) => Success<LaunchedOrchestrator> | Failure<string>;

/** Why the supervisor ended: another holds the lock, the worker is not desired, a signal, or the drain ended. */
export type SupervisorExit = 'busy' | 'notDesired' | 'signal' | 'drained';

export type RunWorkerSupervisorInput = {
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  /** Aborted (SIGTERM, SIGHUP): stops the orchestrator and exits, `desired` untouched. */
  signal: AbortSignal;
  /** Also receives every line (tests). */
  logger?: Logger;
  /** Tests: the orchestrator launcher, the CLI bundle, the pass interval, the backoff, the waits, the queue watch period, the git env. */
  launchOrchestrator?: OrchestratorLauncher;
  entryScript?: string;
  passIntervalMs?: number;
  backoffMs?: number;
  backoffMaxMs?: number;
  healthyAfterMs?: number;
  processExitWaitMs?: number;
  retentionIntervalMs?: number;
  watchIntervalMs?: number;
  env?: NodeJS.ProcessEnv;
};

/**
 * The supervisor process body: one per project, no user code, no
 * network. Checks git, takes `locks/supervisor/` (a second copy exits), exits at once without
 * `state.json` or with `desired: stopped`. Then: SIGTERMs a live orchestrator left by an earlier
 * supervisor and waits for it (bounded, then SIGKILL; executors are never touched), recovers
 * both queues' orphans, and loops:
 * - keeps the orchestrator alive: an exit while `desired` is `running` is a crash, relaunched
 *   after a backoff (5 s doubling to 5 min, back to 5 s once one stayed up 10 min). At each
 *   launch it computes the pool size the way the orchestrator will, for its slot cleanup;
 * - every pass, `cleanupWorkerLeftovers`;
 * - the drain: it watches `execution/running/` (fs.watch plus a periodic re-read); once
 *   `desired` is `stopped` and no worker executor is alive, it re-reads `desired` one last time
 *   (still holding its lock): still `stopped`, it stops the orchestrator, reads `desired` again
 *   and exits only if it is still `stopped`; `running` again (a `start` during the drain), it
 *   goes on (relaunching the orchestrator if it was stopped).
 * A `start` can still land between the supervisor's last read and the release of its lock (it
 * then sees a live supervisor and launches nothing): after a drained or not-desired exit, once
 * the lock is released, the supervisor reads `desired` once more and, `running` with no
 * supervisor alive, launches a new one, so `desired: running` never ends with no worker.
 * On `signal` it stops its orchestrator (bounded wait, then SIGKILL) and exits without writing
 * `desired`: only `start`, `stop` and `restart` write it.
 */
export async function runWorkerSupervisor(input: RunWorkerSupervisorInput): Promise<Success<SupervisorExit> | Failure<string>> {
  const { projectRoot, globalConfigFolderPath, signal } = input;
  const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return onDisk;
  const { projectName } = onDisk.data;
  const worker = { globalConfigFolderPath, projectName };
  const logger = tee(createWorkerLogLogger({ ...worker, process: 'supervisor', verbose: onDisk.data.verbose ?? false }), input.logger);

  const git = await assertMinimumGitVersion(input.env ? { env: input.env } : {});
  if (!git.success) {
    logger.error(git.data);
    return git;
  }
  const lock = await acquireWorkerProcessLock({ ...worker, process: 'supervisor' });
  if (!lock.success) {
    logger.info(`another supervisor holds the lock: exiting (${lock.data.message})`);
    return success<SupervisorExit>('busy');
  }

  const timings = resolveTimings(input);
  const readDesired = async () => {
    const state = await readWorkerState(worker);
    if (!state.success) logger.warn(state.data);
    return state.success ? state.data : undefined;
  };
  const desiredIsRunning = async () => (await readDesired())?.desired === 'running';
  const launcher: OrchestratorLauncher =
    input.launchOrchestrator ?? ((launch) => launchOrchestrator({ ...launch, ...(input.entryScript ? { entryScript: input.entryScript } : {}) }));

  const wakes = createWakeSignal();
  const orchestrator = createOrchestratorChild({
    launch: () => launcher({ projectRoot, globalConfigFolderPath, projectName }),
    resolvePoolSize: async () => {
      const state = await readDesired();
      const config = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
      return resolveWorkerCapacity({ state, localConfig: config.success ? config.data : onDisk.data }).poolSize;
    },
    backoff: timings.backoff,
    exitWaitMs: timings.exitWaitMs,
    wakeAt: wakes.wakeAt,
    logger,
  });
  let unwatch = () => undefined as void;
  signal.addEventListener('abort', wakes.wake);

  let recheckStartAfterLockRelease = false;
  try {
    const state = await readDesired();
    if (state?.desired !== 'running') {
      recheckStartAfterLockRelease = true;
      logger.info(state ? 'desired is stopped: exiting' : 'no state.json: exiting');
      return success<SupervisorExit>('notDesired');
    }
    logger.info(`supervisor of "${projectName}" started (pid ${process.pid}, git ${git.data})`);

    await stopLeftoverOrchestrators({ worker, exitWaitMs: timings.exitWaitMs, logger });
    const executionQueue = await openQueuesAndRecoverOrphans({ ...worker, projectRoot, watchIntervalMs: input.watchIntervalMs, logger });
    unwatch = executionQueue.watch(wakes.wake);

    const exit = await runSupervisorLoop({
      signal,
      wakes,
      desiredIsRunning,
      orchestrator,
      drain: createDrain({ executionQueue, desiredIsRunning, orchestrator, logger }),
      passes: createPassSchedule({ passIntervalMs: timings.passIntervalMs, retentionIntervalMs: timings.retentionIntervalMs, wakeAt: wakes.wakeAt }),
      runPass: ({ retention, desiredIsRunning: running }) =>
        runSupervisorPass({
          ...worker,
          projectRoot,
          poolSize: orchestrator.poolSize(),
          retention,
          logRetentionMaxAgeDays: onDisk.data.logRetention?.maxAgeDays,
          desiredIsRunning: running,
          entryScript: input.entryScript,
          logger,
        }),
    });
    if (exit === 'drained') recheckStartAfterLockRelease = true;
    if (exit === 'signal') logger.info('signal received: stopping');
    await orchestrator.stop();
    logger.info('supervisor stopped');
    return success(exit);
  } catch (error) {
    logger.error(`supervisor failed: ${errorText(error)}`);
    await orchestrator.stop().catch(() => undefined);
    return failure(`supervisor failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    signal.removeEventListener('abort', wakes.wake);
    unwatch();
    wakes.dispose();
    await lock.data();
    if (recheckStartAfterLockRelease) await honorStartAfterExit({ worker, projectRoot, desiredIsRunning, entryScript: input.entryScript, env: input.env, logger });
  }
}

function resolveTimings(input: RunWorkerSupervisorInput) {
  return {
    exitWaitMs: input.processExitWaitMs ?? WORKER_PROCESS_EXIT_WAIT_MS,
    passIntervalMs: input.passIntervalMs ?? SUPERVISOR_PASS_INTERVAL_MS,
    retentionIntervalMs: input.retentionIntervalMs ?? WORKER_RETENTION_INTERVAL_MS,
    backoff: {
      firstMs: input.backoffMs ?? ORCHESTRATOR_RESTART_BACKOFF_MS,
      maxMs: input.backoffMaxMs ?? ORCHESTRATOR_RESTART_BACKOFF_MAX_MS,
      healthyAfterMs: input.healthyAfterMs ?? ORCHESTRATOR_HEALTHY_AFTER_MS,
    },
  };
}

/** SIGTERMs a live orchestrator left by an earlier supervisor and waits for it (bounded, then SIGKILL). */
async function stopLeftoverOrchestrators({ worker, exitWaitMs, logger }: { worker: Worker; exitWaitMs: number; logger: Logger }): Promise<void> {
  const leftoverOrchestrators = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
  if (leftoverOrchestrators.length === 0) return;
  logger.info(`an orchestrator left by an earlier supervisor runs (pid ${leftoverOrchestrators.map((holder) => holder.pid).join(', ')}): stopping it`);
  await stopWorkerProcesses({ owners: leftoverOrchestrators, waitMs: exitWaitMs, logger, label: 'orchestrator' });
}

/** Opens both queues and recovers their orphans (failures are logged); returns the execution queue the drain watches. */
async function openQueuesAndRecoverOrphans(input: Worker & {
  projectRoot: string;
  watchIntervalMs: number | undefined;
  logger: Logger;
}): Promise<ExecutionQueue> {
  const { globalConfigFolderPath, projectName, projectRoot, logger } = input;
  const watch = input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {};
  const executionQueue = openExecutionQueue({ globalConfigFolderPath, projectName, ...watch });
  const dueQueue = openDueQueue({ globalConfigFolderPath, projectName, ...watch });
  const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName: DISCOVERY_SCAN_LOCK_HOLDER, lockMode: 'wait' as const, projectName, logger };
  await recoverDueOrphans({ dueQueue, executionQueue, logger }).catch((error: unknown) => logger.error(`due queue orphan recovery failed: ${errorText(error)}`));
  await recoverExecutionOrphans({ queue: executionQueue, projectRoot, gitLock, logger }).catch((error: unknown) =>
    logger.error(`execution queue orphan recovery failed: ${errorText(error)}`),
  );
  return executionQueue;
}

/** After a drained or not-desired exit, once the lock is released: `desired: running` with no supervisor alive launches a new one. */
async function honorStartAfterExit(input: {
  worker: Worker;
  projectRoot: string;
  desiredIsRunning: () => Promise<boolean>;
  entryScript: string | undefined;
  env: NodeJS.ProcessEnv | undefined;
  logger: Logger;
}): Promise<void> {
  const { worker, logger } = input;
  try {
    if (!(await input.desiredIsRunning())) return;
    if ((await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })).length > 0) return;
    const pid = launchSupervisorProcess({
      projectRoot: input.projectRoot,
      ...worker,
      ...(input.entryScript ? { entryScript: input.entryScript } : {}),
      ...(input.env ? { env: input.env } : {}),
    });
    logger.info(`a start came during this supervisor's exit: launched a new supervisor (pid ${pid})`);
  } catch (error) {
    logger.error(`could not launch a new supervisor after a start during the exit: ${errorText(error)}`);
  }
}
