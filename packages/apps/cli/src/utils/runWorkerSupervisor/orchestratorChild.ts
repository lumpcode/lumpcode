import type { Failure, Logger, Success } from '@lumpcode/core';

import type { LaunchedOrchestrator } from '../launchOrchestrator';

export type OrchestratorRestartBackoff = {
  firstMs: number;
  maxMs: number;
  /** An orchestrator that stayed up this long resets the backoff to `firstMs` when it exits. */
  healthyAfterMs: number;
};

export type CreateOrchestratorChildInput = {
  launch: () => Success<LaunchedOrchestrator> | Failure<string>;
  /** Computed before each launch, the way the orchestrator will, for the supervisor's slot cleanup. */
  resolvePoolSize: () => Promise<number>;
  backoff: OrchestratorRestartBackoff;
  /** Bounded wait after SIGTERM before SIGKILL. */
  exitWaitMs: number;
  /** Schedules a supervisor loop wake (the relaunch after a backoff). */
  wakeAt: (ms: number) => void;
  logger: Logger;
};

/** The supervisor's one orchestrator child: launched, relaunched after crashes with a backoff, and stopped. */
export type OrchestratorChild = {
  /** The pool size computed at the last launch (1 before any). */
  poolSize: () => number;
  /** Launches the orchestrator if none runs and no crash backoff is pending. */
  keepAlive: () => Promise<void>;
  /** SIGTERMs the orchestrator and waits for it (bounded, then SIGKILL). Later exits are not crashes. */
  stop: () => Promise<void>;
  /** After a stop the drain cancelled: exits count as crashes again and the next `keepAlive` launches at once. */
  resumeAfterCancelledStop: () => void;
};

function sendSignalBestEffort(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    return;
  }
}

function nextBackoffMs({ previousMs, uptimeMs, backoff }: { previousMs: number | undefined; uptimeMs: number; backoff: OrchestratorRestartBackoff }): number {
  if (previousMs === undefined || uptimeMs >= backoff.healthyAfterMs) return backoff.firstMs;
  return Math.min(previousMs * 2, backoff.maxMs);
}

export function createOrchestratorChild(input: CreateOrchestratorChildInput): OrchestratorChild {
  const { logger, wakeAt, exitWaitMs } = input;
  let child: (LaunchedOrchestrator & { startedAt: number }) | undefined;
  let stoppingChild = false;
  let poolSize = 1;
  let backoffMs: number | undefined;
  let relaunchAt = 0;

  const onCrash = (uptimeMs: number) => {
    backoffMs = nextBackoffMs({ previousMs: backoffMs, uptimeMs, backoff: input.backoff });
    relaunchAt = Date.now() + backoffMs;
    logger.info(`the orchestrator is relaunched in ${backoffMs} ms if desired is still running`);
    wakeAt(backoffMs);
  };

  const launch = async () => {
    poolSize = await input.resolvePoolSize();
    const launched = input.launch();
    if (!launched.success) {
      logger.error(launched.data);
      onCrash(0);
      return;
    }
    const started = { ...launched.data, startedAt: Date.now() };
    child = started;
    logger.info(`orchestrator launched (pid ${started.pid}, ${poolSize} discovery worktrees)`);
    void started.exited.then(({ code, signal: exitSignal }) => {
      if (child !== started) return;
      child = undefined;
      if (stoppingChild) return;
      logger.warn(`the orchestrator (pid ${started.pid}) exited (code ${code}${exitSignal ? `, ${exitSignal}` : ''})`);
      onCrash(Date.now() - started.startedAt);
    });
  };

  return {
    poolSize: () => poolSize,
    keepAlive: async () => {
      if (child) return;
      // relaunchAt keeps other wakes (queue watch, pass, start) from relaunching during the backoff;
      // the backoff timer set in onCrash is what relaunches. That timer can fire a little before
      // Date.now() reaches relaunchAt (timers use a monotonic clock, Date.now() the wall clock, which
      // can also be moved back), and nothing else would wake the loop until the next pass (30 s).
      // So when the time has not come yet, wake again for exactly what is left: never early, never late.
      const untilRelaunchMs = relaunchAt - Date.now();
      if (untilRelaunchMs <= 0) await launch();
      else wakeAt(untilRelaunchMs);
    },
    stop: async () => {
      const current = child;
      if (!current) return;
      stoppingChild = true;
      logger.info(`stopping the orchestrator (pid ${current.pid})`);
      sendSignalBestEffort(current.pid, 'SIGTERM');
      const exited = await Promise.race([current.exited.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), exitWaitMs))]);
      if (!exited) {
        logger.warn(`the orchestrator (pid ${current.pid}) did not exit ${Math.round(exitWaitMs / 1000)} s after SIGTERM: killed`);
        sendSignalBestEffort(current.pid, 'SIGKILL');
        await current.exited;
      }
      child = undefined;
    },
    resumeAfterCancelledStop: () => {
      stoppingChild = false;
      relaunchAt = 0;
    },
  };
}
