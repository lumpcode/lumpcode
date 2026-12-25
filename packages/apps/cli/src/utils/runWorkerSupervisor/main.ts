import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import {
  DISCOVERY_SCAN_LOCK_HOLDER,
  SUPERVISOR_PASS_INTERVAL_MS,
  WORKER_PROCESS_EXIT_WAIT_MS,
  WORKER_RETENTION_INTERVAL_MS,
} from '../../consts';
import { assertMinimumGitVersion } from '../assertMinimumGitVersion';
import { cleanupWorkerLeftovers } from '../cleanupWorkerLeftovers';
import { type ExecutionQueue, openExecutionQueue } from '../executionQueue';
import { superviseFollowups } from '../followupHost';
import { type LaunchedOrchestrator, launchOrchestrator } from '../launchOrchestrator';
import { recoverExecutionOrphans } from '../lumpExecutionPlanning';
import { countWorkerRunningLumpExecutions } from '../orchestratorDispatcher';
import { recoverDueOrphans } from '../orchestratorPlanner';
import { openDueQueue } from '../orchestratorTick';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { launchSupervisorProcess } from '../startWorker';
import { acquireWorkerProcessLock, listLiveWorkerProcessLockHolders, stopWorkerProcesses } from '../workerLocks';
import { createWorkerLogLogger } from '../workerLog';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';
import { createOrchestratorChild, type OrchestratorChild } from './orchestratorChild';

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

type Context = {
  input: RunWorkerSupervisorInput;
  worker: { globalConfigFolderPath: string; projectName: string };
  logger: Logger;
  desiredIsRunning: () => Promise<boolean>;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.stack ?? error.message : String(error));

function tee(primary: Logger, extra: Logger | undefined): Logger {
  if (!extra) return primary;
  const both = (level: 'error' | 'warn' | 'info' | 'verbose') => (message: string) => {
    primary[level](message);
    extra[level](`[supervisor] ${message}`);
  };
  const logger: Logger = { error: both('error'), warn: both('warn'), info: both('info'), verbose: both('verbose'), child: () => logger };
  return logger;
}

/**
 * The supervisor process body: one per project, no user code, no network.
 * Checks git, takes `locks/supervisor/`, stops any leftover orchestrator and recovers queue
 * orphans, then loops: keeps the orchestrator alive (crash backoff), runs periodic leftover
 * cleanup and followup supervision, and drains cleanly once `desired` is `stopped` and no worker
 * executor runs. After a drained or not-desired exit and lock release, re-checks `desired` so a
 * concurrent `start` never leaves no worker. On `signal`, stops the orchestrator without writing
 * `desired`.
 */
export async function runWorkerSupervisor(input: RunWorkerSupervisorInput): Promise<Success<SupervisorExit> | Failure<string>> {
  const localConfigFolderPath = path.join(input.projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return onDisk;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: onDisk.data.projectName };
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

  const readState = async () => {
    const state = await readWorkerState(worker);
    if (!state.success) logger.warn(state.data);
    return state.success ? state.data : undefined;
  };
  const ctx: Context = { input, worker, logger, desiredIsRunning: async () => (await readState())?.desired === 'running' };

  let recheckStartAfterLockRelease = false;
  try {
    const state = await readState();
    if (state?.desired !== 'running') {
      recheckStartAfterLockRelease = true;
      logger.info(state ? 'desired is stopped: exiting' : 'no state.json: exiting');
      return success<SupervisorExit>('notDesired');
    }
    logger.info(`supervisor of "${worker.projectName}" started (pid ${process.pid}, git ${git.data})`);

    const exitWaitMs = input.processExitWaitMs ?? WORKER_PROCESS_EXIT_WAIT_MS;
    await stopLeftoverOrchestrators(ctx, exitWaitMs);
    const executionQueue = await openQueuesAndRecoverOrphans(ctx);
    const exit = await runSupervisorLoop({
      ctx,
      exitWaitMs,
      executionQueue,
      resolvePoolSize: async () => {
        const currentState = await readState();
        const config = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
        return resolveWorkerCapacity({ state: currentState, localConfig: config.success ? config.data : onDisk.data }).poolSize;
      },
      logRetentionMaxAgeDays: onDisk.data.logRetention?.maxAgeDays,
    });
    if (exit === 'drained') recheckStartAfterLockRelease = true;
    logger.info('supervisor stopped');
    return success(exit);
  } catch (error) {
    logger.error(`supervisor failed: ${errorText(error)}`);
    return failure(`supervisor failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await lock.data();
    if (recheckStartAfterLockRelease) await honorStartAfterExit(ctx);
  }
}

function createWakeSignal() {
  let pending = false;
  let notify: (() => void) | undefined;
  return {
    wake: () => {
      pending = true;
      notify?.();
    },
    clearPending: () => {
      pending = false;
    },
    sleepUntil: (deadlineMs: number, signal: AbortSignal): Promise<void> => {
      if (signal.aborted || pending) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          notify = undefined;
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, deadlineMs - Date.now()));
        notify = done;
        signal.addEventListener('abort', done, { once: true });
      });
    },
  };
}

function createDrain({ ctx, executionQueue, orchestrator }: { ctx: Context; executionQueue: ExecutionQueue; orchestrator: OrchestratorChild }) {
  const { desiredIsRunning, logger } = ctx;
  let loggedDrain = false;
  const stopOnceIdle = async (): Promise<'drained' | 'recheck'> => {
    loggedDrain = false;
    if (await desiredIsRunning()) return 'recheck';
    logger.info('desired is stopped and no worker executor runs: stopping');
    await orchestrator.stop();
    if (!(await desiredIsRunning())) return 'drained';
    logger.info('desired is running again: the drain is cancelled');
    return 'recheck';
  };
  return {
    step: async (): Promise<'drained' | 'recheck' | 'waitingForExecutors'> => {
      const { count } = await countWorkerRunningLumpExecutions(executionQueue);
      if (count === 0) return stopOnceIdle();
      if (!loggedDrain) logger.info(`draining: ${count} worker executor(s) running, the worker stops when they end`);
      loggedDrain = true;
      return 'waitingForExecutors';
    },
    cancel: () => {
      if (loggedDrain) logger.info('desired is running again: the drain is cancelled');
      loggedDrain = false;
    },
  };
}

function createPassRunner({ ctx, poolSize, logRetentionMaxAgeDays }: { ctx: Context; poolSize: () => number; logRetentionMaxAgeDays: number | undefined }) {
  const { input, worker, logger } = ctx;
  const passIntervalMs = input.passIntervalMs ?? SUPERVISOR_PASS_INTERVAL_MS;
  const retentionIntervalMs = input.retentionIntervalMs ?? WORKER_RETENTION_INTERVAL_MS;
  let nextPassAt = 0;
  let nextRetentionAt = 0;
  return async (desiredIsRunning: boolean): Promise<number> => {
    const now = Date.now();
    if (now < nextPassAt) return nextPassAt;
    nextPassAt = now + passIntervalMs;
    const retention = now >= nextRetentionAt;
    if (retention) nextRetentionAt = now + retentionIntervalMs;
    await cleanupWorkerLeftovers({
      ...worker,
      projectRoot: input.projectRoot,
      poolSize: poolSize(),
      retention,
      ...(logRetentionMaxAgeDays !== undefined ? { logRetentionMaxAgeDays } : {}),
      logger,
    }).catch((error: unknown) => logger.error(`cleanup failed: ${errorText(error)}`));
    if (desiredIsRunning) {
      await superviseFollowups({ ...worker, projectRoot: input.projectRoot, logger, ...(input.entryScript ? { entryScript: input.entryScript } : {}) })
        .catch((error: unknown) => logger.error(`followup supervision failed: ${errorText(error)}`));
    }
    return nextPassAt;
  };
}

async function runSupervisorLoop({ ctx, exitWaitMs, executionQueue, resolvePoolSize, logRetentionMaxAgeDays }: {
  ctx: Context;
  exitWaitMs: number;
  executionQueue: ExecutionQueue;
  resolvePoolSize: () => Promise<number>;
  logRetentionMaxAgeDays: number | undefined;
}): Promise<'drained' | 'signal'> {
  const { input, worker, logger } = ctx;
  const { projectRoot, signal } = input;
  const wakes = createWakeSignal();
  const orchestrator = createOrchestratorChild({
    launch: () =>
      input.launchOrchestrator
        ? input.launchOrchestrator({ ...worker, projectRoot })
        : launchOrchestrator({ ...worker, projectRoot, ...(input.entryScript ? { entryScript: input.entryScript } : {}) }),
    resolvePoolSize,
    backoffMs: input.backoffMs,
    backoffMaxMs: input.backoffMaxMs,
    healthyAfterMs: input.healthyAfterMs,
    exitWaitMs,
    onCrashWake: wakes.wake,
    logger,
  });
  const drain = createDrain({ ctx, executionQueue, orchestrator });
  const runPassIfDue = createPassRunner({ ctx, poolSize: orchestrator.poolSize, logRetentionMaxAgeDays });
  const unwatch = executionQueue.watch(wakes.wake);
  try {
    while (!signal.aborted) {
      wakes.clearPending();
      const running = await ctx.desiredIsRunning();
      let relaunchAt: number | undefined;
      if (running) {
        drain.cancel();
        relaunchAt = await orchestrator.keepAlive();
      } else {
        const step = await drain.step();
        if (step === 'drained') return 'drained';
        if (step === 'recheck') continue;
      }
      const nextPassAt = await runPassIfDue(running);
      await wakes.sleepUntil(Math.min(relaunchAt ?? Infinity, nextPassAt), signal);
    }
    logger.info('signal received: stopping');
    await orchestrator.stop();
    return 'signal';
  } catch (error) {
    await orchestrator.stop().catch(() => undefined);
    throw error;
  } finally {
    unwatch();
  }
}

async function stopLeftoverOrchestrators({ worker, logger }: Context, exitWaitMs: number): Promise<void> {
  const leftover = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
  if (leftover.length === 0) return;
  logger.info(`an orchestrator left by an earlier supervisor runs (pid ${leftover.map((holder) => holder.pid).join(', ')}): stopping it`);
  await stopWorkerProcesses({ owners: leftover, waitMs: exitWaitMs, logger, label: 'orchestrator' });
}

async function openQueuesAndRecoverOrphans({ input, worker, logger }: Context): Promise<ExecutionQueue> {
  const watch = input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {};
  const executionQueue = openExecutionQueue({ ...worker, ...watch });
  const dueQueue = openDueQueue({ ...worker, ...watch });
  const gitLock = { ...worker, gitCwd: input.projectRoot, lumpName: DISCOVERY_SCAN_LOCK_HOLDER, lockMode: 'wait' as const, logger };
  await recoverDueOrphans({ dueQueue, executionQueue, logger }).catch((error: unknown) => logger.error(`due queue orphan recovery failed: ${errorText(error)}`));
  await recoverExecutionOrphans({ queue: executionQueue, projectRoot: input.projectRoot, gitLock, logger }).catch((error: unknown) =>
    logger.error(`execution queue orphan recovery failed: ${errorText(error)}`),
  );
  return executionQueue;
}

async function honorStartAfterExit({ input, worker, desiredIsRunning, logger }: Context): Promise<void> {
  try {
    if (!(await desiredIsRunning())) return;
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
