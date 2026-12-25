import type { Logger } from '@lumpcode/core';

import { cleanupWorkerLeftovers } from '../cleanupWorkerLeftovers';
import type { ExecutionQueue } from '../executionQueue';
import { superviseFollowups } from '../followupHost';
import { countWorkerRunningLumpExecutions } from '../orchestratorDispatcher';
import type { OrchestratorChild } from './orchestratorChild';
import { errorText } from './supervisorLogger';
import type { WakeSignal } from './wakeSignal';

/**
 * `drained`: the orchestrator is stopped and `desired` is still `stopped`, the supervisor exits.
 * `recheck`: a drain stop was attempted or cancelled, run the loop again at once.
 * `waitingForExecutors`: worker executors still run, the drain goes on.
 */
export type DrainStep = 'drained' | 'recheck' | 'waitingForExecutors';

export type Drain = {
  /** Called while `desired` is not `running`. */
  step: () => Promise<DrainStep>;
  /** Called while `desired` is `running`: logs a cancelled drain once. */
  cancel: () => void;
};

/**
 * Once no worker executor is alive, re-reads `desired` (still holding the supervisor lock): still
 * `stopped`, it stops the orchestrator and reads `desired` again, so a `start` during the stop
 * cancels the drain instead of leaving no worker.
 */
export function createDrain(input: {
  executionQueue: ExecutionQueue;
  desiredIsRunning: () => Promise<boolean>;
  orchestrator: OrchestratorChild;
  logger: Logger;
}): Drain {
  const { desiredIsRunning, orchestrator, logger } = input;
  let loggedDrain = false;

  const stopOnceIdle = async (): Promise<DrainStep> => {
    loggedDrain = false;
    if (await desiredIsRunning()) return 'recheck';
    logger.info('desired is stopped and no worker executor runs: stopping');
    await orchestrator.stop();
    if (!(await desiredIsRunning())) return 'drained';
    logger.info('desired is running again: the drain is cancelled');
    orchestrator.resumeAfterCancelledStop();
    return 'recheck';
  };

  return {
    step: async () => {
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

/** Paces the supervisor's periodic pass and, less often, its log retention. */
export type PassSchedule = {
  /** `undefined` when no pass is due; otherwise schedules the next one and says whether this one runs retention. */
  takeDuePass: () => { retention: boolean } | undefined;
};

export function createPassSchedule(input: { passIntervalMs: number; retentionIntervalMs: number; wakeAt: (ms: number) => void }): PassSchedule {
  let nextPassAt = 0;
  let nextRetentionAt = 0;
  return {
    takeDuePass: () => {
      if (Date.now() < nextPassAt) return undefined;
      nextPassAt = Date.now() + input.passIntervalMs;
      input.wakeAt(input.passIntervalMs);
      const retention = Date.now() >= nextRetentionAt;
      if (retention) nextRetentionAt = Date.now() + input.retentionIntervalMs;
      return { retention };
    },
  };
}

/** One pass: `cleanupWorkerLeftovers`, then the followups while `desired` is `running`. Failures are logged. */
export async function runSupervisorPass(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  poolSize: number;
  retention: boolean;
  logRetentionMaxAgeDays: number | undefined;
  desiredIsRunning: boolean;
  entryScript: string | undefined;
  logger: Logger;
}): Promise<void> {
  const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
  await cleanupWorkerLeftovers({
    projectRoot,
    globalConfigFolderPath,
    projectName,
    poolSize: input.poolSize,
    retention: input.retention,
    ...(input.logRetentionMaxAgeDays !== undefined ? { logRetentionMaxAgeDays: input.logRetentionMaxAgeDays } : {}),
    logger,
  }).catch((error: unknown) => logger.error(`cleanup failed: ${errorText(error)}`));
  if (!input.desiredIsRunning) return;
  await superviseFollowups({ globalConfigFolderPath, projectName, projectRoot, logger, ...(input.entryScript ? { entryScript: input.entryScript } : {}) })
    .catch((error: unknown) => logger.error(`followup supervision failed: ${errorText(error)}`));
}

/**
 * Runs until `signal` aborts (`signal`) or the drain ends (`drained`). Each wake: while `desired` is
 * `running`, keeps the orchestrator alive; otherwise advances the drain. Then the periodic pass when
 * due, and sleeps until the next wake.
 */
export async function runSupervisorLoop(input: {
  signal: AbortSignal;
  wakes: WakeSignal;
  desiredIsRunning: () => Promise<boolean>;
  orchestrator: OrchestratorChild;
  drain: Drain;
  passes: PassSchedule;
  runPass: (pass: { retention: boolean; desiredIsRunning: boolean }) => Promise<void>;
}): Promise<'drained' | 'signal'> {
  const { signal, wakes, drain } = input;
  while (!signal.aborted) {
    wakes.clearPending();
    const running = await input.desiredIsRunning();
    if (running) {
      drain.cancel();
      await input.orchestrator.keepAlive();
    } else {
      const step = await drain.step();
      if (step === 'drained') return 'drained';
      if (step === 'recheck') continue;
    }
    const pass = input.passes.takeDuePass();
    if (pass) await input.runPass({ retention: pass.retention, desiredIsRunning: running });
    await wakes.sleepUnlessPending(signal);
  }
  return 'signal';
}
