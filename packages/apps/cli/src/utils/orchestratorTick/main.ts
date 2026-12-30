import type { Logger } from '@lumpcode/core';

import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { sweepClosedFollowups } from '../followupHost';
import type { OrchestratorGroupStatus, OrchestratorStatusHandle } from '../orchestratorStatus';
import { resolveWatchedGroups } from '../readGroupConfigs';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { sweepSessions as defaultSweepSessions } from '../sweepSessions';
import type { WorkerHealthTracker } from '../workerHealth';
import {
  createTickState,
  expandWatchedBranches,
  listLumpNamesAt,
  lsRemoteHeads,
  readChangedBranches,
  TICK_LS_REMOTE_TIMEOUT_MS,
  type TickState,
} from './branchReads';
import { type DueQueue, openDueQueue } from './dueQueue';
import { advanceIdleGroups, fireGroup, groupCoveredLumps } from './groupFiring';

export { createTickState, type DueQueue, groupCoveredLumps, listLumpNamesAt, openDueQueue, TICK_LS_REMOTE_TIMEOUT_MS, type TickState };

type TickInput = {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  localConfig: ResolvedProjectLocalConfig;
  state: TickState;
  dueQueue: DueQueue;
  logger: Logger;
  now?: Date;
  status?: OrchestratorStatusHandle;
  /** Records the tick's `ls-remote` as the Git read check and runs the write probe when due. */
  health?: WorkerHealthTracker;
  /** Timeout of the tick's `ls-remote` and of its ref refresh (tests shorten it). */
  networkTimeoutMs?: number;
  /** The orchestrator stopping: kills the tick's network calls, which then fail as a network failure does. */
  signal?: AbortSignal;
  /** The session sweep (tests inject it). */
  sweepSessions?: typeof defaultSweepSessions;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One `ls-remote --heads origin` without a lock: on success the watched branches are re-expanded,
 * the changed ones refreshed and read, and closed followups swept; on failure the last shas stay.
 */
async function refreshWatchedBranches(input: TickInput & { now: Date }): Promise<Awaited<ReturnType<typeof lsRemoteHeads>>> {
  const { projectRoot, globalConfigFolderPath, projectName, state, logger } = input;
  // Wall clock, not `now`: compared with the followup records' `startedAt`.
  const lsRemoteStartedAt = Date.now();
  const heads = await lsRemoteHeads(projectRoot, input.networkTimeoutMs ?? TICK_LS_REMOTE_TIMEOUT_MS, input.signal);
  if (!heads.success) {
    logger.warn(`ls-remote failed, keeping the last shas: ${heads.data}`);
    return heads;
  }
  state.remoteShas = heads.data;
  state.lsRemoteAt = input.now.getTime();
  state.watchedBranches = expandWatchedBranches(input.localConfig, heads.data);
  await readChangedBranches({
    projectRoot,
    localConfig: input.localConfig,
    globalConfigFolderPath,
    projectName,
    state,
    logger,
    ...(input.networkTimeoutMs !== undefined ? { networkTimeoutMs: input.networkTimeoutMs } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  await sweepClosedFollowups({ projectRoot, globalConfigFolderPath, projectName, logger, remoteHeads: heads.data, lsRemoteStartedAt })
    .catch((error: unknown) => logger.warn(`Followup sweep failed: ${errorMessage(error)}`));
  return heads;
}

/** Sets `readComplete` and the watched groups from the branch reads; the implicit group needs every branch read. */
function resolveTickGroups(input: { state: TickState; localConfig: ResolvedProjectLocalConfig; logger: Logger }): void {
  const { state } = input;
  state.readComplete = state.lsRemoteAt !== undefined
    && state.watchedBranches.every((branch) => !state.remoteShas.has(branch) || state.branchReads.has(branch));
  state.groups = resolveWatchedGroups(
    [...state.branchReads.values()].map((read) => read.groups),
    state.readComplete ? { implicitPrimaryBranch: resolvePrimaryBranch(input.localConfig) } : undefined,
  );
  if (!state.readComplete) {
    const unread = state.watchedBranches.filter((branch) => state.remoteShas.has(branch) && !state.branchReads.has(branch));
    input.logger.warn(`not every watched branch is read yet (${unread.join(', ') || 'no ls-remote'}): no due item is cancelled for a group or lump not seen`);
  }
}

async function publishTickStatus(status: OrchestratorStatusHandle, state: TickState, groups: OrchestratorGroupStatus[]): Promise<void> {
  await status.setBranches(
    state.watchedBranches.map((branch) => ({ branch, ...(state.remoteShas.has(branch) ? { remoteSha: state.remoteShas.get(branch)! } : {}) })),
  );
  await status.setGroups(groups);
}

/**
 * One tick of the orchestrator, every 30 s: one `git ls-remote --heads origin`
 * without a lock (a failure keeps the last shas); the watched branches whose sha changed get
 * their refs refreshed, then their groups (`git show`) and lump names (`git ls-tree`) read.
 * No worktree, no slot move, no user code. Each due group either writes its cycle to the due
 * queue (one item per lump × weight, ids from the occurrence, ids already on disk skipped) then
 * its `lastFiredAt`, or, while it still has items queued or running, writes the missing
 * positions of that half-written cycle, if any, and advances `lastFiredAt` (coalesced). A group
 * that cannot fire starts at now (`advanceIdleGroups`). Returns how many due items it wrote.
 */
export async function runOrchestratorTick(input: TickInput): Promise<{ written: number }> {
  const { projectRoot, globalConfigFolderPath, projectName, state, dueQueue, logger } = input;
  const now = input.now ?? new Date();

  const lsRemote = await refreshWatchedBranches({ ...input, now });
  await (input.sweepSessions ?? defaultSweepSessions)({ projectRoot, globalConfigFolderPath, projectName, logger, now })
    .catch((error: unknown) => logger.warn(`Session sweep failed: ${errorMessage(error)}`));
  resolveTickGroups({ state, localConfig: input.localConfig, logger });

  await advanceIdleGroups({ globalConfigFolderPath, projectName, state, now, logger });
  let written = 0;
  const statuses: OrchestratorGroupStatus[] = [];
  for (const group of state.groups) {
    const fired = await fireGroup({ globalConfigFolderPath, projectName, group, state, dueQueue, now, logger });
    statuses.push(fired.status);
    written += fired.written;
  }

  if (input.status) await publishTickStatus(input.status, state, statuses);
  // Not awaited: the write probe (up to 60 s) must not hold the planner wake nor the next tick.
  void input.health?.recordTick({ lsRemote, now }).catch((error: unknown) => logger.warn(`Git health check failed: ${errorMessage(error)}`));
  return { written };
}
