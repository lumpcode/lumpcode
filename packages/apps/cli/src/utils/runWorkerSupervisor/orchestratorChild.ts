import type { Failure, Logger, Success } from '@lumpcode/core';

import {
  ORCHESTRATOR_HEALTHY_AFTER_MS,
  ORCHESTRATOR_RESTART_BACKOFF_MAX_MS,
  ORCHESTRATOR_RESTART_BACKOFF_MS,
} from '../../consts';
import type { LaunchedOrchestrator } from '../launchOrchestrator';

type Backoff = { firstMs: number; maxMs: number; healthyAfterMs: number };

function sendSignalBestEffort(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    return;
  }
}

function nextBackoffMs({ previousMs, uptimeMs, backoff }: { previousMs: number | undefined; uptimeMs: number; backoff: Backoff }): number {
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

/** Manages the supervisor's orchestrator child: launch, crash backoff, and bounded SIGTERM/SIGKILL stop. */
export function createOrchestratorChild(input: {
  launch: () => Success<LaunchedOrchestrator> | Failure<string>;
  resolvePoolSize: () => Promise<number>;
  backoffMs?: number;
  backoffMaxMs?: number;
  healthyAfterMs?: number;
  exitWaitMs: number;
  onCrashWake: () => void;
  logger: Logger;
}) {
  const { logger, onCrashWake, exitWaitMs } = input;
  const backoff: Backoff = {
    firstMs: input.backoffMs ?? ORCHESTRATOR_RESTART_BACKOFF_MS,
    maxMs: input.backoffMaxMs ?? ORCHESTRATOR_RESTART_BACKOFF_MAX_MS,
    healthyAfterMs: input.healthyAfterMs ?? ORCHESTRATOR_HEALTHY_AFTER_MS,
  };
  let child: (LaunchedOrchestrator & { startedAt: number }) | undefined;
  let poolSize = 1;
  let backoffMs: number | undefined;
  let relaunchAt = 0;

  const scheduleRelaunch = (uptimeMs: number): number => {
    backoffMs = nextBackoffMs({ previousMs: backoffMs, uptimeMs, backoff });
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

export type OrchestratorChild = ReturnType<typeof createOrchestratorChild>;
