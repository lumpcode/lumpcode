import { type BranchName, isLumpName, type Logger } from '@lumpcode/core';

import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import type { LumpExecutionId } from '../../types/TaggedIds';
import type { ExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import type { killExecutionLeftovers } from '../killExecutionLeftovers';
import { recoverExecutionOrphans } from '../lumpExecutionPlanning';
import type { OrchestratorStatusHandle } from '../orchestratorStatus';
import type { DueQueue, TickState } from '../orchestratorTick';
import { resolveBranchPrefix } from '../resolveBranchPrefix';
import { acquireContextReservationLock } from '../workerLocks';
import {
  branchDiscoveryNeeds,
  buildBatchQueues,
  candidateBranchesByLump,
  type DueItemOutcome,
  groupCancellation,
  nowIso,
  planDueItem,
} from './batchFill';
import {
  type BranchDiscoveryRunner,
  createPlannerState,
  discoverBranches,
  type PlannerState,
  sleep,
  waitsForRunningChild,
} from './branchDiscovery';

export { type BranchDiscoveryRunner, createPlannerState, type PlannerState };

export type PlannerContext = {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  localConfig: ResolvedProjectLocalConfig;
  /** `start --maxParallelRun` or `local.json`. */
  maxParallelRun: number;
  owner: ProcessOwner;
  dueQueue: DueQueue;
  executionQueue: ExecutionQueue;
  /** The tick's last read: groups, lump names per branch, last `ls-remote`. */
  tickState: TickState;
  state: PlannerState;
  logger: Logger;
  status?: OrchestratorStatusHandle;
  /** Default `PASS_TWO_READY_DELAY_MS` (60 s); injected short in tests. */
  readyDelayMs?: number;
  runBranchDiscovery?: BranchDiscoveryRunner;
  /** Default `killExecutionLeftovers` (injected in tests). */
  killLeftovers?: typeof killExecutionLeftovers;
  /** Stops waiting for children: the claimed due items are re-queued. */
  signal?: AbortSignal;
  /** Called when a slot move fails at `stage: 'fetch'`. */
  onFetchFailure?: () => void;
};

export type PlanBatchResult = {
  claimed: number;
  planned: LumpExecutionId[];
  nothingToDo: number;
  cancelled: number;
  /** Due items put back in `queued/`: their lump was not read by the branch's running child. */
  waiting: number;
  notReadyBranches: BranchName[];
};

function byBatchOrder(a: DueItemFile, b: DueItemFile): number {
  return a.dueAt.localeCompare(b.dueAt) || a.groupId.localeCompare(b.groupId) || a.cyclePosition - b.cyclePosition;
}

/** A due item whose planning stopped midway: `planned` when its LumpExecution exists, else back to `queued/`. */
export async function settleDueItem(ctx: Pick<PlannerContext, 'executionQueue' | 'logger'>, item: DueItemFile): Promise<{ requeue: true } | { result: DueItemResult }> {
  const executions = [
    ...(await ctx.executionQueue.list('queued')),
    ...(await ctx.executionQueue.list('running')),
    ...(await ctx.executionQueue.list('done')),
  ];
  const filled = executions.find(({ item: execution }) => execution.dueItemId === item.id);
  if (filled) {
    ctx.logger.info(`due item ${item.id} recovered: already planned as ${filled.item.id}`);
    return { result: { status: 'planned', finishedAt: nowIso(), lumpExecutionId: filled.item.id } };
  }
  ctx.logger.info(`due item ${item.id} recovered: re-queued`);
  return { requeue: true };
}

/** Re-queues the due queue's orphans, or completes one already planned: the planner before each batch, the supervisor at its start. */
export async function recoverDueOrphans(ctx: Pick<PlannerContext, 'dueQueue' | 'executionQueue' | 'logger'>): Promise<void> {
  await ctx.dueQueue.recoverOrphans((item) => settleDueItem(ctx, item));
}

/**
 * After a batch failed: its due items this process still holds in `running/` are settled like
 * orphans. Orphan recovery never takes them (their owner, this process, is alive), and the tick
 * would coalesce their group's fires for as long as they stay there.
 */
async function releaseHeldDueItems(ctx: PlannerContext, batch: DueItemFile[]): Promise<void> {
  const ids = new Set(batch.map((item) => item.id));
  for (const { item, owner, orphan } of await ctx.dueQueue.list('running')) {
    if (orphan || !ids.has(item.id) || owner?.pid !== ctx.owner.pid || owner.startId !== ctx.owner.startId) continue;
    const settled = await settleDueItem(ctx, item);
    if ('requeue' in settled) await ctx.dueQueue.requeue(item.id, item);
    else await ctx.dueQueue.complete(item.id, settled.result);
  }
}

/** The worker's LumpExecutions queued or running (a `dueItemId`; `lumpcode run` ones are not the worker's). */
async function workerExecutionCount(queue: ExecutionQueue): Promise<number> {
  const entries = [...(await queue.list('queued')), ...(await queue.list('running'))];
  return entries.filter(({ item }) => item.dueItemId !== undefined).length;
}

/**
 * One batch of the planner: recovers the due queue's orphans,
 * claims the first n due items (`dueAt`, group, `cyclePosition`), n = `maxParallelRun` minus the
 * worker's LumpExecutions queued or running; runs branch discovery for each candidate branch
 * of their lumps (the watched branches where the lump folder exists); then, under the context
 * reservation lock only, recovers the execution queue's orphans, excludes reserved contexts,
 * builds one planning queue per lump and fills: each due item in order takes the next entry of
 * its lump's queue as a LumpExecution (`dueItemId`, `branchSuffix`), else ends `nothingToDo`
 * (or goes back to `queued/` when a running child did not read its lump); right before that
 * write, one whose group (tick's last read) is gone, disabled or no longer covers its lump ends
 * `cancelled` and takes no contexts.
 */
export async function planBatch(ctx: PlannerContext): Promise<PlanBatchResult> {
  const { dueQueue, executionQueue, tickState, logger } = ctx;
  const result: PlanBatchResult = { claimed: 0, planned: [], nothingToDo: 0, cancelled: 0, waiting: 0, notReadyBranches: [] };
  if (tickState.lsRemoteAt === undefined) return result;

  await recoverDueOrphans(ctx);
  const n = ctx.maxParallelRun - (await workerExecutionCount(executionQueue));
  if (n <= 0) return result;
  const queued = (await dueQueue.list('queued')).map(({ item }) => item).sort(byBatchOrder);
  const batch: DueItemFile[] = [];
  for (const item of queued) {
    if (batch.length >= n) break;
    const waitingForUnreadBranches = !tickState.readComplete && groupCancellation(tickState, item) !== undefined;
    if (waitingForUnreadBranches) continue;
    if (isLumpName(item.lumpName) && waitsForRunningChild(ctx.state, item.lumpName)) continue;
    if (await dueQueue.claim(item.id, ctx.owner)) batch.push(item);
  }
  result.claimed = batch.length;
  if (batch.length === 0) return result;
  logger.info(`batch of ${batch.length} due item(s) (capacity ${n}): ${batch.map((item) => item.id).join(', ')}`);
  try {
    return await planClaimedBatch(ctx, batch, result);
  } catch (error) {
    await releaseHeldDueItems(ctx, batch).catch((releaseError: unknown) =>
      logger.error(`batch failed and its due items could not be released: ${String(releaseError)}`),
    );
    throw error;
  }
}

/**
 * Plans a claimed batch: branch discovery for its lumps' candidate branches, then, under the
 * context reservation lock only, execution orphan recovery, the planning queues, and one
 * `planDueItem` per item in batch order. Every item goes back to `queued/` when the signal
 * aborted during discovery or the lock could not be taken.
 */
async function planClaimedBatch(ctx: PlannerContext, batch: DueItemFile[], result: PlanBatchResult): Promise<PlanBatchResult> {
  const { dueQueue, executionQueue, tickState, logger } = ctx;
  const candidates = candidateBranchesByLump({ batch, tickState, state: ctx.state, localConfig: ctx.localConfig });
  const discovered = await discoverBranches(ctx, branchDiscoveryNeeds(candidates));
  result.notReadyBranches = discovered.notReady;

  if (ctx.signal?.aborted) {
    await requeueAll(dueQueue, batch);
    return result;
  }

  const lock = await acquireContextReservationLock({ globalConfigFolderPath: ctx.globalConfigFolderPath, projectName: ctx.projectName, logger });
  if (!lock.success) {
    logger.error(`context reservation lock: ${lock.data.message}; due items re-queued`);
    await requeueAll(dueQueue, batch);
    return result;
  }
  try {
    const gitLock: GitCommonDirLockContext = {
      globalConfigFolderPath: ctx.globalConfigFolderPath,
      gitCwd: ctx.projectRoot,
      lumpName: '__orchestrator__',
      lockMode: 'wait',
      projectName: ctx.projectName,
      logger,
    };
    await recoverExecutionOrphans({ queue: executionQueue, projectRoot: ctx.projectRoot, gitLock, logger, ...(ctx.killLeftovers ? { killLeftovers: ctx.killLeftovers } : {}) });
    const batchQueues = await buildBatchQueues({
      projectRoot: ctx.projectRoot,
      executionQueue,
      tickState,
      batch,
      lines: discovered.lines,
      branchPrefix: resolveBranchPrefix(ctx.localConfig),
    });
    for (const item of batch) {
      const outcome = await planDueItem({ dueQueue, executionQueue, tickState, logger, item, batchQueues, discovered, candidates });
      tallyOutcome(result, outcome);
    }
  } finally {
    await lock.data();
  }
  return result;
}

async function requeueAll(dueQueue: DueQueue, batch: DueItemFile[]): Promise<void> {
  for (const item of batch) await dueQueue.requeue(item.id, item);
}

function tallyOutcome(result: PlanBatchResult, outcome: DueItemOutcome): void {
  if (outcome.kind === 'planned') result.planned.push(outcome.lumpExecutionId);
  else if (outcome.kind === 'cancelled') result.cancelled++;
  else if (outcome.kind === 'nothingToDo') result.nothingToDo++;
  else if (outcome.kind === 'waiting') result.waiting++;
}

export type PlannerLoop = {
  /** Asks for a batch (the due queue's watch, an executor's end, the tick). */
  wake(): void;
  /** Aborts the loop and in-flight branch discovery, and resolves once they ended. */
  stop(): Promise<void>;
};

/**
 * The planner loop: woken by the due queue's watch, a change in the execution
 * queue (an executor's end) or `wake()`; after a batch that claimed items it plans again at once.
 * A batch is planned once: a late branch discovery child ending wakes nothing.
 */
export function runPlannerLoop(ctx: PlannerContext & { onBatch?: (result: PlanBatchResult) => void; watchIntervalMs?: number }): PlannerLoop {
  const controller = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
  let pending = true;
  let notify: () => void = () => undefined;
  const wake = () => {
    pending = true;
    notify();
  };
  const unwatch = [ctx.dueQueue.watch(wake), ctx.executionQueue.watch(wake)];
  signal.addEventListener('abort', () => notify(), { once: true });
  const loop = (async () => {
    while (!signal.aborted) {
      if (!pending) {
        await new Promise<void>((resolve) => (notify = resolve));
        notify = () => undefined;
        continue;
      }
      pending = false;
      try {
        const batch = await planBatch({ ...ctx, signal });
        ctx.onBatch?.(batch);
        if (batch.claimed > 0) pending = true;
      } catch (error) {
        ctx.logger.error(`batch failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        await sleep(1_000, signal);
      }
    }
  })();
  return {
    wake,
    async stop() {
      controller.abort();
      for (const stopWatching of unwatch) stopWatching();
      await loop;
      // The abort above signals the children too: wait for them to exit before the
      // orchestrator releases its lock, so no slot move outlives a stop.
      await Promise.allSettled(
        [...ctx.state.children.values()]
          .filter((child) => child.outcome === undefined)
          .map((child) => child.promise),
      );
    },
  };
}
