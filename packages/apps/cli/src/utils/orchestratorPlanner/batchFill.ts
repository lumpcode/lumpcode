import { type BranchName, isLumpName, type Logger, type LumpName } from '@lumpcode/core';

import type { DueItemFile, DueItemResult, PlanningQueue, PlanningQueueEntry } from '../../types/DueItem';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import type { LumpExecutionId } from '../../types/TaggedIds';
import { type ExecutionQueue, newLumpExecutionId } from '../executionQueue';
import { lumpExecutionBranchSuffix } from '../lumpBranchName';
import { buildPlanningQueues, openLumpBranches, readReservations } from '../lumpExecutionPlanning';
import { type DueQueue, groupCoveredLumps, type TickState } from '../orchestratorTick';
import { type discoverBranches, noLineKey, type PlannerState } from './branchDiscovery';

type DiscoveredBranches = Awaited<ReturnType<typeof discoverBranches>>;

/** Which cap stopped a lump's planning queue. */
type QueueCap = 'maximumNumberOfConcurrentBranches' | 'maxParallelRuns';

/** What the batch fills due items from: one planning queue per lump, and the cap that stopped each capped one. */
export type BatchQueues = {
  queues: Map<LumpName, PlanningQueue>;
  cappedBy: Map<LumpName, QueueCap>;
};

/** How one due item of a batch ended. */
export type DueItemOutcome =
  | { kind: 'requeued' }
  | { kind: 'waiting' }
  | { kind: 'cancelled' }
  | { kind: 'nothingToDo' }
  | { kind: 'planned'; lumpExecutionId: LumpExecutionId };

export function nowIso(): string {
  return new Date().toISOString();
}

/** `cancelled` with its reason when the item's group (tick's last read) is gone, disabled or no longer covers its lump. */
export function groupCancellation(tickState: TickState, item: DueItemFile): string | undefined {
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

/** Per lump of the batch: the watched branches whose last read has the lump, minus the ones already known to have no line for it. */
export function candidateBranchesByLump(input: {
  batch: DueItemFile[];
  tickState: TickState;
  state: PlannerState;
  localConfig: ResolvedProjectLocalConfig;
}): Map<LumpName, BranchName[]> {
  const { tickState, state, localConfig } = input;
  const candidates = new Map<LumpName, BranchName[]>();
  for (const lumpName of new Set(input.batch.map((item) => item.lumpName).filter(isLumpName))) {
    const branches = tickState.watchedBranches.filter((branch) => {
      const read = tickState.branchReads.get(branch);
      if (!read?.lumpNames.includes(lumpName)) return false;
      return !state.noLine.has(noLineKey({ branch, sha: read.sha, lumpName, localConfig }));
    });
    candidates.set(lumpName, branches);
  }
  return candidates;
}

/** The candidates inverted: per branch, the lumps branch discovery must read there. */
export function branchDiscoveryNeeds(candidates: Map<LumpName, BranchName[]>): Map<BranchName, Set<LumpName>> {
  const needs = new Map<BranchName, Set<LumpName>>();
  for (const [lumpName, branches] of candidates) {
    for (const branch of branches) needs.set(branch, (needs.get(branch) ?? new Set()).add(lumpName));
  }
  return needs;
}

function dueItemsPerLump(batch: DueItemFile[]): Map<LumpName, number> {
  const demand = new Map<LumpName, number>();
  for (const item of batch) {
    if (isLumpName(item.lumpName)) demand.set(item.lumpName, (demand.get(item.lumpName) ?? 0) + 1);
  }
  return demand;
}

/**
 * Builds the batch's planning queues from the discovered lines, excluding reserved contexts;
 * only the lumps with a `maximumNumberOfConcurrentBranches` line count their open branches.
 * Call under the context reservation lock.
 */
export async function buildBatchQueues(input: {
  projectRoot: string;
  executionQueue: ExecutionQueue;
  tickState: TickState;
  batch: DueItemFile[];
  lines: DiscoveredBranches['lines'];
  /** Work-branch namespace (`resolveBranchPrefix` of the project config). */
  branchPrefix: string;
}): Promise<BatchQueues> {
  const { executionQueue, tickState, lines, branchPrefix } = input;
  const reservations = await readReservations(executionQueue, branchPrefix);
  const reserved = new Map([...reservations.contexts].map(([lumpName, held]) => [lumpName, new Set(held.keys())]));
  const demand = dueItemsPerLump(input.batch);

  const openBranches = new Map<LumpName, number>();
  const done = (await executionQueue.list('done')).map(({ item }) => item);
  for (const lumpName of demand.keys()) {
    if (!lines.some((line) => line.lumpName === lumpName && line.maximumNumberOfConcurrentBranches !== undefined)) continue;
    const open = await openLumpBranches({
      projectRoot: input.projectRoot,
      lumpName,
      remoteHeads: tickState.remoteShas,
      listedAt: tickState.lsRemoteAt ?? 0,
      reservations,
      done,
      branchPrefix,
    });
    openBranches.set(lumpName, open.length);
  }

  const activeRuns = new Map([...reservations.branches].map(([lumpName, branches]) => [lumpName, branches.length]));
  const cappedBy = new Map<LumpName, QueueCap>();
  const onCap = (lumpName: LumpName) => cappedBy.set(lumpName, 'maximumNumberOfConcurrentBranches');
  const onParallelCap = (lumpName: LumpName) => cappedBy.set(lumpName, 'maxParallelRuns');
  const queues = buildPlanningQueues({ lines, reserved, openBranches, activeRuns, demand, onCap, onParallelCap });
  return { queues, cappedBy };
}

/** Why a due item with no queue entry left has nothing to do: a cap, no ready line, or no free context. */
function nothingToDoMessage(input: { item: DueItemFile; candidates: BranchName[]; discovered: DiscoveredBranches; cap: QueueCap | undefined }): string {
  const { item, candidates, discovered, cap } = input;
  if (cap !== undefined) return `${cap} reached for lump ${item.lumpName}`;
  const hasLine = discovered.lines.some((line) => line.lumpName === item.lumpName);
  const notReady = candidates.filter((branch) => discovered.notReady.includes(branch));
  if (!hasLine && notReady.length > 0) return `no ready line for lump ${item.lumpName} (${notReady.join(', ')} not ready)`;
  return `no free context for lump ${item.lumpName}`;
}

function lumpExecutionFor(input: { id: LumpExecutionId; item: DueItemFile; entry: PlanningQueueEntry }): LumpExecutionFile {
  const { id, item, entry } = input;
  const contextNames = entry.contexts.map((context) => context.name);
  return {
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
}

/**
 * Settles one claimed due item: `cancelled` when its group no longer covers it (back to `queued/`
 * while the tick's read is incomplete), else the next entry of its lump's queue as a LumpExecution;
 * with no entry left, back to `queued/` when a running child did not read its lump, else `nothingToDo`.
 */
export async function planDueItem(input: {
  dueQueue: DueQueue;
  executionQueue: ExecutionQueue;
  tickState: TickState;
  logger: Logger;
  item: DueItemFile;
  batchQueues: BatchQueues;
  discovered: DiscoveredBranches;
  candidates: Map<LumpName, BranchName[]>;
}): Promise<DueItemOutcome> {
  const { dueQueue, executionQueue, tickState, logger, item, discovered } = input;
  const complete = (done: Omit<DueItemResult, 'finishedAt'>) => dueQueue.complete(item.id, { ...done, finishedAt: nowIso() });

  const reason = groupCancellation(tickState, item);
  if (reason !== undefined) {
    if (!tickState.readComplete) {
      await dueQueue.requeue(item.id, item);
      return { kind: 'requeued' };
    }
    await complete({ status: 'cancelled', message: reason });
    logger.info(`due item ${item.id} cancelled: ${reason}`);
    return { kind: 'cancelled' };
  }

  const lumpName = isLumpName(item.lumpName) ? item.lumpName : undefined;
  const entry = lumpName !== undefined ? input.batchQueues.queues.get(lumpName)?.shift() : undefined;
  if (!entry) {
    const candidates = lumpName !== undefined ? input.candidates.get(lumpName) ?? [] : [];
    const notReadBy = candidates.filter((branch) => lumpName !== undefined && discovered.unread.get(branch)?.has(lumpName));
    if (notReadBy.length > 0) {
      await dueQueue.requeue(item.id, item);
      logger.info(`due item ${item.id}: not ready, lump ${item.lumpName} not read by the running child (${notReadBy.join(', ')}); back in queued/`);
      return { kind: 'waiting' };
    }
    const cap = lumpName !== undefined ? input.batchQueues.cappedBy.get(lumpName) : undefined;
    const message = nothingToDoMessage({ item, candidates, discovered, cap });
    await complete({ status: 'nothingToDo', message });
    logger.info(`due item ${item.id}: nothing to do (${message})`);
    return { kind: 'nothingToDo' };
  }

  const id = newLumpExecutionId();
  const lumpExecution = lumpExecutionFor({ id, item, entry });
  // The LumpExecution first: a crash before the due item completes is resolved by orphan recovery.
  await executionQueue.enqueue(lumpExecution);
  await complete({ status: 'planned', lumpExecutionId: id });
  logger.info(`due item ${item.id}: planned ${id} (lump ${item.lumpName}, ${entry.line.discoveryBranch}, contexts ${lumpExecution.contextNames.join(', ')})`);
  return { kind: 'planned', lumpExecutionId: id };
}
