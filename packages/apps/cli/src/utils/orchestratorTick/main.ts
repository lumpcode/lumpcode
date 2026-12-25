import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isLumpName, type Logger, type LumpName } from '@lumpcode/core';

import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { createFileQueue, type FileQueue, parseRunningFileName } from '../fileQueue';
import { filterLumpNames } from '../filterLumpNames';
import { sweepClosedFollowups } from '../followupHost';
import { DEFAULT_GROUP_CRON } from '../groupConfig';
import { dueCronOccurrence, dueItemId, readGroupCronState, writeGroupCronState } from '../groupCronState';
import { buildWeightedCycle } from '../orchestratorPlanner/weightedCycle';
import type { OrchestratorGroupStatus, OrchestratorStatusHandle } from '../orchestratorStatus';
import { resolveWatchedGroups, type WatchedGroup } from '../readGroupConfigs';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { sweepSessions as defaultSweepSessions } from '../sweepSessions';
import { groupCronStatePath, workerQueueDirPath } from '../workerPaths';
import {
  createTickState,
  expandWatchedBranches,
  listLumpNamesAt,
  lsRemoteHeads,
  readChangedBranches,
  TICK_LS_REMOTE_TIMEOUT_MS,
  type TickState,
} from './branchReads';

export { createTickState, listLumpNamesAt, TICK_LS_REMOTE_TIMEOUT_MS, type TickState };

export type DueQueue = FileQueue<DueItemFile, DueItemResult>;

/** The project's due queue, `~/.lumpcode/workers/<project>/queues/due/`. */
export function openDueQueue(input: { globalConfigFolderPath: string; projectName: string; watchIntervalMs?: number }): DueQueue {
  return createFileQueue<DueItemFile, DueItemResult>({
    queueDir: workerQueueDirPath({ ...input, queue: 'due' }),
    ...(input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {}),
  });
}

/** The lumps a group covers: the union of lump folders on every watched branch, filtered by include / exclude. */
export function groupCoveredLumps(state: TickState, group: Pick<WatchedGroup, 'config'>): LumpName[] {
  const all = new Set<LumpName>();
  for (const read of state.branchReads.values()) for (const name of read.lumpNames) all.add(name);
  return filterLumpNames({ names: [...all].sort(), include: group.config?.include, exclude: group.config?.exclude }).filter(isLumpName);
}

/** Every id in `queued/`, `running/` or `done/`, read from the file names only. */
async function dueIdsOnDisk(queueDir: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const folder of ['queued', 'running', 'done'] as const) {
    for (const name of await fs.readdir(path.join(queueDir, folder)).catch(() => [] as string[])) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue;
      const id = folder === 'running' ? parseRunningFileName(name)?.id : name.slice(0, -'.json'.length);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * A group that cannot fire (`disabled`, invalid, `duplicateId`) has its `lastFiredAt` moved to
 * now at each tick, and a group whose file is gone has its cron state deleted: a
 * group that is `ok` again fires at its next occurrence, never at once, after a restart too.
 * Deletion waits for every watched branch to be read (unseen is not gone).
 */
async function advanceIdleGroups(input: { globalConfigFolderPath: string; projectName: string; state: TickState; now: Date; logger: Logger }): Promise<void> {
  const { state, now } = input;
  const ok = new Set(state.groups.filter((group) => group.state === 'ok').map((group) => group.id));
  for (const id of new Set(state.groups.map((group) => group.id))) {
    if (!ok.has(id)) await writeGroupCronState({ ...input, groupId: id, lastFiredAt: now.toISOString() });
  }
  if (!state.readComplete) return;
  const known = new Set(state.groups.map((group) => group.id));
  const groupsDir = path.dirname(groupCronStatePath({ ...input, groupId: 'x' }));
  for (const name of await fs.readdir(groupsDir).catch(() => [] as string[])) {
    if (!name.endsWith('.cron.json') || known.has(name.slice(0, -'.cron.json'.length))) continue;
    await fs.rm(path.join(groupsDir, name), { force: true });
    input.logger.info(`group ${name.slice(0, -'.cron.json'.length)}: file gone, its cron state deleted`);
  }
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
export async function runOrchestratorTick(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  localConfig: ResolvedProjectLocalConfig;
  state: TickState;
  dueQueue: DueQueue;
  logger: Logger;
  now?: Date;
  status?: OrchestratorStatusHandle;
  /** Timeout of the tick's `ls-remote` and of its ref refresh (tests shorten it). */
  networkTimeoutMs?: number;
  /** The orchestrator stopping: kills the tick's network calls, which then fail as a network failure does. */
  signal?: AbortSignal;
  /** The session sweep (tests inject it). */
  sweepSessions?: typeof defaultSweepSessions;
}): Promise<{ written: number }> {
  const { projectRoot, globalConfigFolderPath, projectName, state, dueQueue, logger } = input;
  const now = input.now ?? new Date();

  // Wall clock, not `now`: compared with the followup records' `startedAt`.
  const lsRemoteStartedAt = Date.now();
  const heads = await lsRemoteHeads(projectRoot, input.networkTimeoutMs ?? TICK_LS_REMOTE_TIMEOUT_MS, input.signal);
  if (heads.success) {
    state.remoteShas = heads.data;
    state.lsRemoteAt = now.getTime();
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
      .catch((error: unknown) => logger.warn(`Followup sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  } else {
    logger.warn(`ls-remote failed, keeping the last shas: ${heads.data}`);
  }
  await (input.sweepSessions ?? defaultSweepSessions)({ projectRoot, globalConfigFolderPath, projectName, logger, now }).catch((error: unknown) =>
    logger.warn(`Session sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  state.readComplete = state.lsRemoteAt !== undefined
    && state.watchedBranches.every((branch) => !state.remoteShas.has(branch) || state.branchReads.has(branch));
  state.groups = resolveWatchedGroups(
    [...state.branchReads.values()].map((read) => read.groups),
    state.readComplete ? { implicitPrimaryBranch: resolvePrimaryBranch(input.localConfig) } : undefined,
  );
  if (!state.readComplete) {
    const unread = state.watchedBranches.filter((branch) => state.remoteShas.has(branch) && !state.branchReads.has(branch));
    logger.warn(`not every watched branch is read yet (${unread.join(', ') || 'no ls-remote'}): no due item is cancelled for a group or lump not seen`);
  }

  const queueDir = workerQueueDirPath({ globalConfigFolderPath, projectName, queue: 'due' });
  const cronInput = { globalConfigFolderPath, projectName };
  await advanceIdleGroups({ ...cronInput, state, now, logger });
  let written = 0;
  const statuses: OrchestratorGroupStatus[] = [];
  for (const group of state.groups) {
    const cron = group.config?.cron ?? DEFAULT_GROUP_CRON;
    const groupStatus: OrchestratorGroupStatus = {
      id: group.id,
      discoveryBranch: group.discoveryBranch,
      ...(group.implicit ? { implicit: true } : {}),
      cron,
      state: group.state,
      ...(group.error !== undefined ? { error: group.error } : {}),
    };
    statuses.push(groupStatus);
    if (group.state !== 'ok' || !group.config) continue;

    const cronState = await readGroupCronState({ ...cronInput, groupId: group.id });
    const lastFiredAt = cronState ? new Date(cronState.lastFiredAt) : undefined;
    const occurrence = dueCronOccurrence({ cron, now, ...(lastFiredAt ? { lastFiredAt } : {}) });
    if (occurrence.nextFireAt) groupStatus.nextFireAt = occurrence.nextFireAt.toISOString();
    groupStatus.lastFiredAt = occurrence.lastFiredAt.toISOString();
    if (!occurrence.due) {
      if (cronState?.lastFiredAt !== occurrence.lastFiredAt.toISOString()) {
        await writeGroupCronState({ ...cronInput, groupId: group.id, lastFiredAt: occurrence.lastFiredAt.toISOString() });
      }
      continue;
    }

    const due = occurrence.due;
    const covered = groupCoveredLumps(state, group);
    const cycle = buildWeightedCycle(Object.fromEntries(covered.map((name) => [name, group.config!.weights[name] ?? 1])));
    const write = async (dueAt: Date) => {
      const existing = await dueIdsOnDisk(queueDir);
      const ids: string[] = [];
      for (const [cyclePosition, lumpName] of cycle.entries()) {
        const id = dueItemId(group.id, dueAt, cyclePosition);
        if (existing.has(id)) continue;
        await dueQueue.enqueue({ version: 1, id, createdAt: now.toISOString(), trigger: 'cron', dueAt: dueAt.toISOString(), groupId: group.id, lumpName, cyclePosition });
        ids.push(id);
      }
      written += ids.length;
      return ids;
    };
    const priorCyclePendingItems = [...(await dueQueue.list('queued')), ...(await dueQueue.list('running'))].filter(
      ({ item }) => item.groupId === group.id && item.dueAt !== due.toISOString(),
    );
    if (priorCyclePendingItems.length > 0) {
      const halfWrittenDueAts = priorCyclePendingItems
        .map(({ item }) => item.dueAt)
        .filter((dueAt) => !lastFiredAt || new Date(dueAt) > lastFiredAt);
      for (const dueAt of new Set(halfWrittenDueAts)) {
        const resumed = await write(new Date(dueAt));
        if (resumed.length > 0) logger.info(`group ${group.id}: cycle of ${dueAt} was half-written, ${resumed.length} missing due item(s) written`);
      }
      logger.info(`group ${group.id}: fire at ${due.toISOString()} coalesced (${priorCyclePendingItems.length} due item(s) of its last cycle still queued or running)`);
    } else {
      for (const name of Object.keys(group.config.weights)) {
        if (!isLumpName(name) || !covered.includes(name)) logger.warn(`group ${group.id}: weight for "${name}", a lump the group does not cover`);
      }
      const ids = await write(due);
      logger.info(
        cycle.length === 0
          ? `group ${group.id}: fired at ${due.toISOString()}, no lump to cover`
          : `group ${group.id}: fired at ${due.toISOString()}, ${ids.length} due item(s) [${cycle.join(', ')}]${ids.length < cycle.length ? `, ${cycle.length - ids.length} already written` : ''}`,
      );
    }
    await writeGroupCronState({ ...cronInput, groupId: group.id, lastFiredAt: due.toISOString() });
    groupStatus.lastFiredAt = due.toISOString();
  }

  if (input.status) {
    await input.status.setBranches(
      state.watchedBranches.map((branch) => ({ branch, ...(state.remoteShas.has(branch) ? { remoteSha: state.remoteShas.get(branch)! } : {}) })),
    );
    await input.status.setGroups(statuses);
  }
  return { written };
}
