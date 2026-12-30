import type { Logger } from '@lumpcode/core';

import type { LumpExecutionResult } from '../../types/LumpExecution';
import type { ExecutionQueue } from '../executionQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { recoverExecutionOrphans } from '../lumpExecutionPlanning';
import { isOwnerProcessLive } from '../processStartId';
import { type ExecutorEntryInput, spawnInternalEntry } from '../spawnInternalEntry';
import { workerLogFilePath } from '../workerPaths';
import { readWorkerState } from '../workerState';

/** A started executor: its pid and a promise of its exit code. */
export type StartedExecutor = { pid: number; exited: Promise<number | null> };

/** Starts one executor for a LumpExecution id (default: a detached `executor` internal entry). */
export type ExecutorStarter = (input: { lumpExecutionId: string }) => StartedExecutor;

/**
 * The worker's running LumpExecutions: `running/` files with a `dueItemId` and a
 * live owner. A `lumpcode run` LumpExecution (no `dueItemId`) is not the worker's, and an
 * adopted orphan's owner is its recoverer, not an executor.
 */
export async function countWorkerRunningLumpExecutions(queue: ExecutionQueue): Promise<{ count: number; ids: Set<string> }> {
  const ids = new Set<string>();
  for (const { item, owner, orphan } of await queue.list('running')) {
    if (item.dueItemId === undefined || !owner || orphan) continue;
    if (await isOwnerProcessLive(owner)) ids.add(item.id);
  }
  return { count: ids.size, ids };
}

function defaultStarter(input: { projectRoot: string; globalConfigFolderPath: string; projectName: string; verbose?: boolean; entryScript?: string }): ExecutorStarter {
  return ({ lumpExecutionId }) => {
    const entryInput: ExecutorEntryInput = {
      lumpExecutionId,
      projectRoot: input.projectRoot,
      globalConfigFolderPath: input.globalConfigFolderPath,
      ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
    };
    const child = spawnInternalEntry({
      entry: 'executor',
      input: entryInput,
      detached: true,
      cwd: input.projectRoot,
      logPath: workerLogFilePath(input),
      ...(input.entryScript ? { entryScript: input.entryScript } : {}),
    });
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.once('error', () => resolve(null));
    });
    return { pid: child.pid ?? -1, exited };
  };
}

/** First wait before starting again an executor that exited before claiming; doubles each time. */
export const DEFAULT_START_FAILURE_BACKOFF_MS = 5_000;
const MAX_START_FAILURE_BACKOFF_MS = 5 * 60_000;
/** After this many exits before claiming, the LumpExecution is cancelled as `failed`. */
export const DEFAULT_MAX_START_FAILURES = 5;

export type DispatcherLoop = {
  wake(): void;
  stop(): Promise<void>;
};

/**
 * The dispatcher, a loop of the orchestrator with no user code and no git: on each
 * wake (execution queue watch, an executor's exit, `wake()`) it recovers the execution queue's
 * orphans (`killExecutionLeftovers`, then `done/` as orphaned) and starts detached executors,
 * FIFO by creation, while the worker's running LumpExecutions plus executors started but not
 * yet claimed (in memory) are below `maxParallelRun`, unless `state.json` says `desired:
 * stopped` (re-read each pass). Each executor claims its own file and exits if the claim fails.
 * Logs claimed, pid and exit code.
 */
export function runDispatcherLoop(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  executionQueue: ExecutionQueue;
  maxParallelRun: number;
  logger: Logger;
  verbose?: boolean;
  startExecutor?: ExecutorStarter;
  /** Default `killExecutionLeftovers` (injected in tests). */
  killLeftovers?: typeof killExecutionLeftovers;
  /** Detached executors re-run this CLI bundle (tests). */
  entryScript?: string;
  startFailureBackoffMs?: number;
  maxStartFailures?: number;
  /** Called with the `done/<id>.json` result of each executor that exits after claiming. */
  onExecutionDone?: (result: LumpExecutionResult) => void;
}): DispatcherLoop {
  const { executionQueue: queue, logger } = input;
  const start = input.startExecutor ?? defaultStarter(input);
  const killLeftovers = input.killLeftovers ?? killExecutionLeftovers;
  const gitLock: GitCommonDirLockContext = {
    globalConfigFolderPath: input.globalConfigFolderPath,
    gitCwd: input.projectRoot,
    lumpName: '__orchestrator__',
    lockMode: 'wait',
    projectName: input.projectName,
    logger,
  };
    /** Started, not yet seen in running/ or done/. */
  const unclaimed = new Map<string, number>();
  const seenClaimed = new Set<string>();
  /** Executors that exited before claiming their file, by id: started again only after a backoff. */
  const startFailures = new Map<string, { count: number; retryAt: number }>();
  const backoffMs = input.startFailureBackoffMs ?? DEFAULT_START_FAILURE_BACKOFF_MS;
  const maxStartFailures = input.maxStartFailures ?? DEFAULT_MAX_START_FAILURES;

  /** An executor exited before it claimed its file (a broken project.json, a failed spawn). */
  async function onExitBeforeClaim(id: string, code: number | null): Promise<void> {
    if (!(await queue.list('queued')).some(({ item }) => item.id === id)) return;
    const count = (startFailures.get(id)?.count ?? 0) + 1;
    if (count >= maxStartFailures) {
      startFailures.delete(id);
      const message = `executor exited ${count} times before claiming the LumpExecution (last exit code ${code})`;
      if (await queue.cancelQueued(id, { status: 'failed', finishedAt: new Date().toISOString(), message })) {
        logger.error(`LumpExecution ${id} failed: ${message}`);
      }
      return;
    }
    const delay = Math.min(backoffMs * 2 ** (count - 1), MAX_START_FAILURE_BACKOFF_MS);
    startFailures.set(id, { count, retryAt: Date.now() + delay });
    logger.warn(`LumpExecution ${id}: executor exited before claiming (code ${code}), started again in ${delay} ms (${count}/${maxStartFailures})`);
  }
  /** Hands the `done/<id>.json` result to `onExecutionDone`, if any. */
  async function reportDone(id: string): Promise<void> {
    if (!input.onExecutionDone) return;
    try {
      const result = (await queue.list('done')).find(({ item }) => item.id === id)?.item.result;
      if (result) input.onExecutionDone(result);
    } catch (error) {
      logger.warn(`LumpExecution ${id}: reading its result failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let stopped = false;
  let draining = false;
  let pending = true;
  let notify: () => void = () => undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const wake = () => {
    pending = true;
    notify();
  };
  function scheduleRetryWake(targetAt: number): void {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      wake();
    }, Math.max(1, targetAt - Date.now()));
    retryTimer.unref();
  }

  async function pass(): Promise<void> {
    await recoverExecutionOrphans({ queue, projectRoot: input.projectRoot, gitLock, logger, killLeftovers });
    // queued/ before running/: a claim between the two reads is in both lists; it counts as running and is never started again.
    const queued = (await queue.list('queued')).map(({ item }) => item);
    const queuedIds = new Set(queued.map((item) => item.id));
    const running = await countWorkerRunningLumpExecutions(queue);
    for (const id of running.ids) {
      if (!seenClaimed.has(id)) {
        seenClaimed.add(id);
        logger.info(`LumpExecution ${id} claimed`);
      }
      unclaimed.delete(id);
    }
    for (const id of unclaimed.keys()) {
      const stillQueuedOrRunning = queuedIds.has(id) || running.ids.has(id);
      if (!stillQueuedOrRunning) unclaimed.delete(id);
    }
    const state = await readWorkerState(input);
    const isDesiredStopped = state.success && state.data?.desired === 'stopped';
    if (isDesiredStopped) {
      if (!draining && queued.length > 0) logger.info(`desired is stopped: ${queued.length} queued LumpExecution(s) wait for the next start`);
      draining = true;
      return;
    }
    draining = false;
    let busy = running.count + unclaimed.size;
    const now = Date.now();
    const nextRetryAt = queued
      .filter((item) => !unclaimed.has(item.id) && !running.ids.has(item.id))
      .map((item) => startFailures.get(item.id)?.retryAt)
      .filter((retryAt): retryAt is number => retryAt !== undefined && retryAt > now)
      .reduce<number | undefined>((min, retryAt) => (min === undefined || retryAt < min ? retryAt : min), undefined);
    if (nextRetryAt !== undefined && !stopped) scheduleRetryWake(nextRetryAt);
    const fifo = queued.filter((item) => !unclaimed.has(item.id) && !running.ids.has(item.id) && (startFailures.get(item.id)?.retryAt ?? 0) <= now).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    for (const item of fifo) {
      if (stopped || busy >= input.maxParallelRun) break;
      let started: StartedExecutor;
      try {
        started = start({ lumpExecutionId: item.id });
      } catch (error) {
        logger.error(`LumpExecution ${item.id}: executor did not start: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      unclaimed.set(item.id, started.pid);
      busy++;
      logger.info(`LumpExecution ${item.id}: executor started (pid ${started.pid}, ${busy}/${input.maxParallelRun})`);
      void started.exited.then(async (code) => {
        const claimed = seenClaimed.has(item.id) || (await queue.list('queued')).every(({ item: queuedItem }) => queuedItem.id !== item.id);
        unclaimed.delete(item.id);
        seenClaimed.delete(item.id);
        logger.info(`LumpExecution ${item.id}: executor pid ${started.pid} exited (code ${code})`);
        if (claimed) {
          startFailures.delete(item.id);
          await reportDone(item.id);
        } else await onExitBeforeClaim(item.id, code).catch((error: unknown) => logger.error(`LumpExecution ${item.id}: ${String(error)}`));
        wake();
      });
    }
  }

  const unwatch = queue.watch(wake);
  const loop = (async () => {
    while (!stopped) {
      if (!pending) {
        await new Promise<void>((resolve) => (notify = resolve));
        notify = () => undefined;
        continue;
      }
      pending = false;
      try {
        await pass();
      } catch (error) {
        logger.error(`dispatch failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  })();

  return {
    wake,
    async stop() {
      stopped = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      unwatch();
      notify();
      await loop;
    },
  };
}
