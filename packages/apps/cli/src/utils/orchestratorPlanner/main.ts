import { type BranchName, isLumpName, type Logger, type LumpName } from '@lumpcode/core';

import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import type { LumpExecutionId } from '../../types/TaggedIds';
import { type ExecutionQueue, newLumpExecutionId } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import type { killExecutionLeftovers } from '../killExecutionLeftovers';
import { lumpExecutionBranchSuffix } from '../lumpBranchName';
import { buildPlanningQueues, openLumpBranches, readReservations, recoverExecutionOrphans } from '../lumpExecutionPlanning';
import type { OrchestratorStatusHandle } from '../orchestratorStatus';
import { type DueQueue, groupCoveredLumps, type TickState } from '../orchestratorTick';
import { acquireContextReservationLock } from '../workerLocks';
import {
  type BranchDiscoveryRunner,
  createPlannerState,
  discoverBranches,
  noLineKey,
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

function nowIso(): string {
  return new Date().toISOString();
}

function byBatchOrder(a: DueItemFile, b: DueItemFile): number {
  return a.dueAt.localeCompare(b.dueAt) || a.groupId.localeCompare(b.groupId) || a.cyclePosition - b.cyclePosition;
}

/** `cancelled` with its reason when the item's group (tick's last read) is gone, disabled or no longer covers its lump. */
function groupCancellation(tickState: TickState, item: DueItemFile): string | undefined {
  const groups = tickState.groups.filter((group) => group.id === item.groupId);
  const group = groups.find((candidate) => candidate.state === 'ok') ?? groups[0];
  if (!group) return `group ${item.groupId} is gone`;
  if (group.state === 'disabled') return `group ${item.groupId} is disabled`;
  if (group.state !== 'ok') return `group ${item.groupId} is gone (${group.state}${group.error ? `: ${group.error}` : ''})`;
  if (!isLumpName(item.lumpName) || !groupCoveredLumps(tickState, group).includes(item.lumpName)) {
    return `group ${item.groupId} no longer covers lump ${item.lumpName}`;
  }
  return undefined;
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

async function planClaimedBatch(ctx: PlannerContext, batch: DueItemFile[], result: PlanBatchResult): Promise<PlanBatchResult> {
  const { dueQueue, executionQueue, tickState, logger } = ctx;
  const complete = (item: DueItemFile, done: Omit<DueItemResult, 'finishedAt'>) => dueQueue.complete(item.id, { ...done, finishedAt: nowIso() });

  const live = batch;

  const needs = new Map<BranchName, Set<LumpName>>();
  const candidateBranchesByLump = new Map<LumpName, BranchName[]>();
  for (const lumpName of new Set(live.map((item) => item.lumpName).filter(isLumpName))) {
    const branches = tickState.watchedBranches.filter((branch) => {
      const read = tickState.branchReads.get(branch);
      if (!read?.lumpNames.includes(lumpName)) return false;
      return !ctx.state.noLine.has(noLineKey({ branch, sha: read.sha, lumpName, localConfig: ctx.localConfig }));
    });
    candidateBranchesByLump.set(lumpName, branches);
    for (const branch of branches) needs.set(branch, (needs.get(branch) ?? new Set()).add(lumpName));
  }
  const discovered = await discoverBranches(ctx, needs);
  result.notReadyBranches = discovered.notReady;

  if (ctx.signal?.aborted) {
    for (const item of live) await dueQueue.requeue(item.id, item);
    return result;
  }

  const lock = await acquireContextReservationLock({ globalConfigFolderPath: ctx.globalConfigFolderPath, projectName: ctx.projectName, logger });
  if (!lock.success) {
    logger.error(`context reservation lock: ${lock.data.message}; due items re-queued`);
    for (const item of live) await dueQueue.requeue(item.id, item);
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
    const reservations = await readReservations(executionQueue);
    const reserved = new Map([...reservations.contexts].map(([lumpName, held]) => [lumpName, new Set(held.keys())]));
    const demand = new Map<LumpName, number>();
    for (const item of live) {
      if (isLumpName(item.lumpName)) demand.set(item.lumpName, (demand.get(item.lumpName) ?? 0) + 1);
    }

    const openBranches = new Map<LumpName, number>();
    const done = (await executionQueue.list('done')).map(({ item }) => item);
    for (const lumpName of demand.keys()) {
      if (!discovered.lines.some((line) => line.lumpName === lumpName && line.maximumNumberOfConcurrentBranches !== undefined)) continue;
      const open = await openLumpBranches({
        projectRoot: ctx.projectRoot,
        lumpName,
        remoteHeads: tickState.remoteShas,
        listedAt: tickState.lsRemoteAt ?? 0,
        reservations,
        done,
      });
      openBranches.set(lumpName, open.length);
    }

    const activeRuns = new Map([...reservations.branches].map(([lumpName, branches]) => [lumpName, branches.length]));
    const cappedBy = new Map<LumpName, 'maximumNumberOfConcurrentBranches' | 'maxParallelRuns'>();
    const onCap = (lumpName: LumpName) => cappedBy.set(lumpName, 'maximumNumberOfConcurrentBranches');
    const onParallelCap = (lumpName: LumpName) => cappedBy.set(lumpName, 'maxParallelRuns');
    const queues = buildPlanningQueues({ lines: discovered.lines, reserved, openBranches, activeRuns, demand, onCap, onParallelCap });

    for (const item of live) {
      const reason = groupCancellation(tickState, item);
      if (reason !== undefined) {
        if (!tickState.readComplete) {
          await dueQueue.requeue(item.id, item);
          continue;
        }
        await complete(item, { status: 'cancelled', message: reason });
        result.cancelled++;
        logger.info(`due item ${item.id} cancelled: ${reason}`);
        continue;
      }
      const itemLumpName = isLumpName(item.lumpName) ? item.lumpName : undefined;
      const entry = itemLumpName !== undefined ? queues.get(itemLumpName)?.shift() : undefined;
      const notReadBy = itemLumpName !== undefined
        ? (candidateBranchesByLump.get(itemLumpName) ?? []).filter((branch) => discovered.unread.get(branch)?.has(itemLumpName))
        : [];
      if (!entry && notReadBy.length > 0) {
        await dueQueue.requeue(item.id, item);
        result.waiting++;
        logger.info(`due item ${item.id}: not ready, lump ${item.lumpName} not read by the running child (${notReadBy.join(', ')}); back in queued/`);
        continue;
      }
      if (!entry) {
        const lumpLines = discovered.lines.filter((line) => line.lumpName === item.lumpName);
        const notReady = itemLumpName !== undefined
          ? (candidateBranchesByLump.get(itemLumpName) ?? []).filter((branch) => discovered.notReady.includes(branch))
          : [];
        const cap = itemLumpName !== undefined ? cappedBy.get(itemLumpName) : undefined;
        const message = cap !== undefined
          ? `${cap} reached for lump ${item.lumpName}`
          : lumpLines.length === 0 && notReady.length > 0
            ? `no ready line for lump ${item.lumpName} (${notReady.join(', ')} not ready)`
            : `no free context for lump ${item.lumpName}`;
        await complete(item, { status: 'nothingToDo', message });
        result.nothingToDo++;
        logger.info(`due item ${item.id}: nothing to do (${message})`);
        continue;
      }
      const id = newLumpExecutionId();
      const contextNames = entry.contexts.map((context) => context.name);
      const lumpExecution: LumpExecutionFile = {
        version: 1,
        id,
        createdAt: nowIso(),
        dueItemId: item.id,
        trigger: 'cron',
        groupId: item.groupId,
        lumpName: item.lumpName,
        discoveryBranch: entry.line.discoveryBranch,
        plannedSha: entry.line.sha,
        baseBranch: entry.line.baseBranch,
        contextNames,
        contexts: entry.contexts,
        branchSuffix: lumpExecutionBranchSuffix({ lumpExecutionId: id, contextNames }),
      };
      // The LumpExecution first: a crash before the due item completes is resolved by orphan recovery.
      await executionQueue.enqueue(lumpExecution);
      await complete(item, { status: 'planned', lumpExecutionId: id });
      result.planned.push(id);
      logger.info(`due item ${item.id}: planned ${id} (lump ${item.lumpName}, ${entry.line.discoveryBranch}, contexts ${contextNames.join(', ')})`);
    }
  } finally {
    await lock.data();
  }
  return result;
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
