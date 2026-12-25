import type { Failure, Logger, Success } from '@lumpcode/core';

import type { LaunchedOrchestrator } from '../launchOrchestrator';

export type OrchestratorRestartBackoff = {
  firstMs: number;
  maxMs: number;
  /** An orchestrator that stayed up this long resets the backoff to `firstMs` when it exits. */
  healthyAfterMs: number;
};

type CreateOrchestratorChildInput = {
  launch: () => Success<LaunchedOrchestrator> | Failure<string>;
  /** Computed before each launch, the way the orchestrator will, for the supervisor's slot cleanup. */
  resolvePoolSize: () => Promise<number>;
  backoff: OrchestratorRestartBackoff;
  /** Bounded wait after SIGTERM before SIGKILL. */
  exitWaitMs: number;
  /** Wakes the supervisor loop when a running orchestrator crashes asynchronously. */
  onCrashWake: () => void;
  logger: Logger;
};

/** The supervisor's one orchestrator child: launched, relaunched after crashes with a backoff, and stopped. */
export type OrchestratorChild = {
  /** The pool size computed at the last launch (1 before any). */
  poolSize: () => number;
  /**
   * Launches the orchestrator if none runs and no crash backoff is pending.
   * Returns the `relaunchAt` timestamp while waiting out a backoff, otherwise `undefined`.
   */
  keepAlive: () => Promise<number | undefined>;
  /** SIGTERMs the orchestrator and waits for it (bounded, then SIGKILL), clearing any pending backoff. */
  stop: () => Promise<void>;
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

async function waitForExit(exited: Promise<unknown>, waitMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      exited.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), waitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createOrchestratorChild(input: CreateOrchestratorChildInput): OrchestratorChild {
  const { logger, onCrashWake, exitWaitMs } = input;
  let child: (LaunchedOrchestrator & { startedAt: number }) | undefined;
  let poolSize = 1;
  let backoffMs: number | undefined;
  let relaunchAt = 0;

  const scheduleRelaunch = (uptimeMs: number): number => {
    backoffMs = nextBackoffMs({ previousMs: backoffMs, uptimeMs, backoff: input.backoff });
    relaunchAt = Date.now() + backoffMs;
    logger.info(`the orchestrator is relaunched in ${backoffMs} ms if desired is still running`);
    return relaunchAt;
  };

  const launch = async (): Promise<number | undefined> => {
    poolSize = await input.resolvePoolSize();
    const launched = input.launch();
    if (!launched.success) {
      logger.error(launched.data);
      return scheduleRelaunch(0);
    }
    const started = { ...launched.data, startedAt: Date.now() };
    child = started;
    logger.info(`orchestrator launched (pid ${started.pid}, ${poolSize} discovery worktrees)`);
    void started.exited.then(({ code, signal: exitSignal }) => {
      if (child !== started) return;
      child = undefined;
      logger.warn(`the orchestrator (pid ${started.pid}) exited (code ${code}${exitSignal ? `, ${exitSignal}` : ''})`);
      scheduleRelaunch(Date.now() - started.startedAt);
      onCrashWake();
    });
    return undefined;
  };

  return {
    poolSize: () => poolSize,
    keepAlive: async () => {
      if (child) return undefined;
      if (Date.now() < relaunchAt) return relaunchAt;
      return launch();
    },
    stop: async () => {
      relaunchAt = 0;
      const current = child;
      if (!current) return;
      // Clear `child` before signalling so `current.exited` is ignored as an intentional stop.
      child = undefined;
      logger.info(`stopping the orchestrator (pid ${current.pid})`);
      sendSignalBestEffort(current.pid, 'SIGTERM');
      if (!(await waitForExit(current.exited, exitWaitMs))) {
        logger.warn(`the orchestrator (pid ${current.pid}) did not exit ${Math.round(exitWaitMs / 1000)} s after SIGTERM: killed`);
        sendSignalBestEffort(current.pid, 'SIGKILL');
        await current.exited;
      }
    },
  };
}
