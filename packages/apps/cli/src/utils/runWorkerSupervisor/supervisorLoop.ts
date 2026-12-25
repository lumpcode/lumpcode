import type { Failure, Logger, Success } from '@lumpcode/core';

import { cleanupWorkerLeftovers } from '../cleanupWorkerLeftovers';
import type { ExecutionQueue } from '../executionQueue';
import { superviseFollowups } from '../followupHost';
import type { LaunchedOrchestrator } from '../launchOrchestrator';
import { countWorkerRunningLumpExecutions } from '../orchestratorDispatcher';
import { createOrchestratorChild, type OrchestratorChild, type OrchestratorRestartBackoff } from './orchestratorChild';

export type SupervisorTimings = {
  exitWaitMs: number;
  passIntervalMs: number;
  retentionIntervalMs: number;
  backoff: OrchestratorRestartBackoff;
};

type RunSupervisorLoopInput = {
  worker: { globalConfigFolderPath: string; projectName: string };
  projectRoot: string;
  signal: AbortSignal;
  executionQueue: ExecutionQueue;
  desiredIsRunning: () => Promise<boolean>;
  launchOrchestrator: () => Success<LaunchedOrchestrator> | Failure<string>;
  resolvePoolSize: () => Promise<number>;
  timings: SupervisorTimings;
  logRetentionMaxAgeDays: number | undefined;
  entryScript: string | undefined;
  logger: Logger;
};

type DrainStep = 'drained' | 'recheck' | 'waitingForExecutors';

const errorText = (error: unknown): string => (error instanceof Error ? error.stack ?? error.message : String(error));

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

/**
 * Once no worker executor is alive, re-reads `desired` (still holding the supervisor lock): still
 * `stopped`, it stops the orchestrator and reads `desired` again, so a `start` during the stop
 * cancels the drain instead of leaving no worker.
 */
function createDrain(input: {
  executionQueue: ExecutionQueue;
  desiredIsRunning: () => Promise<boolean>;
  orchestrator: OrchestratorChild;
  logger: Logger;
}) {
  const { desiredIsRunning, orchestrator, logger } = input;
  let loggedDrain = false;

  const stopOnceIdle = async (): Promise<DrainStep> => {
    loggedDrain = false;
    if (await desiredIsRunning()) return 'recheck';
    logger.info('desired is stopped and no worker executor runs: stopping');
    await orchestrator.stop();
    if (!(await desiredIsRunning())) return 'drained';
    logger.info('desired is running again: the drain is cancelled');
    return 'recheck';
  };

  return {
    step: async (): Promise<DrainStep> => {
      const { count } = await countWorkerRunningLumpExecutions(input.executionQueue);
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

async function runSupervisorPass(input: {
  worker: { globalConfigFolderPath: string; projectName: string };
  projectRoot: string;
  poolSize: number;
  retention: boolean;
  logRetentionMaxAgeDays: number | undefined;
  desiredIsRunning: boolean;
  entryScript: string | undefined;
  logger: Logger;
}): Promise<void> {
  const { worker, projectRoot, logger } = input;
  await cleanupWorkerLeftovers({
    ...worker,
    projectRoot,
    poolSize: input.poolSize,
    retention: input.retention,
    ...(input.logRetentionMaxAgeDays !== undefined ? { logRetentionMaxAgeDays: input.logRetentionMaxAgeDays } : {}),
    logger,
  }).catch((error: unknown) => logger.error(`cleanup failed: ${errorText(error)}`));
  if (!input.desiredIsRunning) return;
  await superviseFollowups({ ...worker, projectRoot, logger, ...(input.entryScript ? { entryScript: input.entryScript } : {}) })
    .catch((error: unknown) => logger.error(`followup supervision failed: ${errorText(error)}`));
}

/**
 * Runs until `signal` aborts (`signal`) or the drain ends (`drained`), stopping the orchestrator
 * before returning or rethrowing. Each wake keeps the orchestrator alive while `desired` is
 * `running` (otherwise advances the drain), runs the periodic pass when due, and sleeps until the
 * next deadline or wake.
 */
export async function runSupervisorLoop(input: RunSupervisorLoopInput): Promise<'drained' | 'signal'> {
  const { signal, timings, logger } = input;
  const wakes = createWakeSignal();
  const orchestrator = createOrchestratorChild({
    launch: input.launchOrchestrator,
    resolvePoolSize: input.resolvePoolSize,
    backoff: timings.backoff,
    exitWaitMs: timings.exitWaitMs,
    onCrashWake: wakes.wake,
    logger,
  });
  const drain = createDrain({ executionQueue: input.executionQueue, desiredIsRunning: input.desiredIsRunning, orchestrator, logger });
  const unwatch = input.executionQueue.watch(wakes.wake);
  let nextPassAt = 0;
  let nextRetentionAt = 0;

  const maybeRunPass = async (running: boolean): Promise<void> => {
    const now = Date.now();
    if (now < nextPassAt) return;
    nextPassAt = now + timings.passIntervalMs;
    const retention = now >= nextRetentionAt;
    if (retention) nextRetentionAt = now + timings.retentionIntervalMs;
    await runSupervisorPass({
      worker: input.worker,
      projectRoot: input.projectRoot,
      poolSize: orchestrator.poolSize(),
      retention,
      logRetentionMaxAgeDays: input.logRetentionMaxAgeDays,
      desiredIsRunning: running,
      entryScript: input.entryScript,
      logger,
    });
  };

  try {
    while (!signal.aborted) {
      wakes.clearPending();
      const running = await input.desiredIsRunning();
      let relaunchAt: number | undefined;
      if (running) {
        drain.cancel();
        relaunchAt = await orchestrator.keepAlive();
      } else {
        const step = await drain.step();
        if (step === 'drained') return 'drained';
        if (step === 'recheck') continue;
      }
      await maybeRunPass(running);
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
