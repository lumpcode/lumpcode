import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isLumpName, type Logger, type LumpName } from '@lumpcode/core';

import { filterLumpNames } from '../filterLumpNames';
import { DEFAULT_GROUP_CRON } from '../groupConfig';
import { dueCronOccurrence, dueItemId, readGroupCronState, writeGroupCronState } from '../groupCronState';
import { buildWeightedCycle } from '../orchestratorPlanner/weightedCycle';
import type { OrchestratorGroupStatus } from '../orchestratorStatus';
import type { WatchedGroup } from '../readGroupConfigs';
import { groupCronStatePath, workerQueueDirPath } from '../workerPaths';
import type { TickState } from './branchReads';
import { dueIdsOnDisk, type DueQueue } from './dueQueue';

type WorkerInput = { globalConfigFolderPath: string; projectName: string };

/** Writes the missing due items of one cycle occurrence and returns the ids it wrote. */
type CycleWriter = (dueAt: Date) => Promise<string[]>;

/** The lumps a group covers: the union of lump folders on every watched branch, filtered by include / exclude. */
export function groupCoveredLumps(state: TickState, group: Pick<WatchedGroup, 'config'>): LumpName[] {
  const all = new Set<LumpName>();
  for (const read of state.branchReads.values()) for (const name of read.lumpNames) all.add(name);
  return filterLumpNames({ names: [...all].sort(), include: group.config?.include, exclude: group.config?.exclude }).filter(isLumpName);
}

/**
 * A group that cannot fire (`disabled`, invalid, `duplicateId`) has its `lastFiredAt` moved to
 * now at each tick, and a group whose file is gone has its cron state deleted: a
 * group that is `ok` again fires at its next occurrence, never at once, after a restart too.
 * Deletion waits for every watched branch to be read (unseen is not gone).
 */
export async function advanceIdleGroups(input: WorkerInput & { state: TickState; now: Date; logger: Logger }): Promise<void> {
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

function initialGroupStatus(group: WatchedGroup): OrchestratorGroupStatus {
  return {
    id: group.id,
    discoveryBranch: group.discoveryBranch,
    ...(group.implicit ? { implicit: true } : {}),
    cron: group.config?.cron ?? DEFAULT_GROUP_CRON,
    state: group.state,
    ...(group.error !== undefined ? { error: group.error } : {}),
  };
}

function createCycleWriter(input: WorkerInput & { groupId: string; cycle: string[]; dueQueue: DueQueue; now: Date }): CycleWriter {
  const { groupId, cycle, dueQueue, now } = input;
  const queueDir = workerQueueDirPath({ ...input, queue: 'due' });
  return async (dueAt) => {
    const existing = await dueIdsOnDisk(queueDir);
    const ids: string[] = [];
    for (const [cyclePosition, lumpName] of cycle.entries()) {
      const id = dueItemId(groupId, dueAt, cyclePosition);
      if (existing.has(id)) continue;
      await dueQueue.enqueue({ version: 1, id, createdAt: now.toISOString(), trigger: 'cron', dueAt: dueAt.toISOString(), groupId, lumpName, cyclePosition });
      ids.push(id);
    }
    return ids;
  };
}

/**
 * The group still has due items of an earlier cycle queued or running: the fire is coalesced.
 * Any of those cycles fired after `lastFiredAt` was half-written (the tick stopped mid-write), so
 * its missing positions are written now. Returns how many due items it wrote.
 */
async function coalesceFire(input: {
  groupId: string;
  due: Date;
  lastFiredAt: Date | undefined;
  pendingDueAts: string[];
  writeCycle: CycleWriter;
  logger: Logger;
}): Promise<number> {
  const { groupId, lastFiredAt, logger } = input;
  const halfWrittenDueAts = input.pendingDueAts.filter((dueAt) => !lastFiredAt || new Date(dueAt) > lastFiredAt);
  let written = 0;
  for (const dueAt of new Set(halfWrittenDueAts)) {
    const resumed = await input.writeCycle(new Date(dueAt));
    written += resumed.length;
    if (resumed.length > 0) logger.info(`group ${groupId}: cycle of ${dueAt} was half-written, ${resumed.length} missing due item(s) written`);
  }
  logger.info(`group ${groupId}: fire at ${input.due.toISOString()} coalesced (${input.pendingDueAts.length} due item(s) of its last cycle still queued or running)`);
  return written;
}

/** Writes the cycle of `due`, warning first about weights for lumps the group does not cover. Returns how many due items it wrote. */
async function fireNewCycle(input: {
  groupId: string;
  due: Date;
  weights: Record<string, number>;
  covered: LumpName[];
  cycle: string[];
  writeCycle: CycleWriter;
  logger: Logger;
}): Promise<number> {
  const { groupId, due, covered, cycle, logger } = input;
  for (const name of Object.keys(input.weights)) {
    if (!isLumpName(name) || !covered.includes(name)) logger.warn(`group ${groupId}: weight for "${name}", a lump the group does not cover`);
  }
  const ids = await input.writeCycle(due);
  logger.info(
    cycle.length === 0
      ? `group ${groupId}: fired at ${due.toISOString()}, no lump to cover`
      : `group ${groupId}: fired at ${due.toISOString()}, ${ids.length} due item(s) [${cycle.join(', ')}]${ids.length < cycle.length ? `, ${cycle.length - ids.length} already written` : ''}`,
  );
  return ids.length;
}

/**
 * Fires one group if its cron is due: either writes its cycle to the due queue (one item per lump ×
 * weight, ids already on disk skipped) or, while an earlier cycle is still queued or running,
 * coalesces the fire. Then records `lastFiredAt`. A group that is not `ok` only gets its status.
 * Returns the group's status line and how many due items it wrote.
 */
export async function fireGroup(input: WorkerInput & {
  group: WatchedGroup;
  state: TickState;
  dueQueue: DueQueue;
  now: Date;
  logger: Logger;
}): Promise<{ status: OrchestratorGroupStatus; written: number }> {
  const { group, state, dueQueue, now, logger } = input;
  const status = initialGroupStatus(group);
  const { config } = group;
  if (group.state !== 'ok' || !config) return { status, written: 0 };

  const cronInput = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName, groupId: group.id };
  const cronState = await readGroupCronState(cronInput);
  const lastFiredAt = cronState ? new Date(cronState.lastFiredAt) : undefined;
  const occurrence = dueCronOccurrence({ cron: status.cron, now, ...(lastFiredAt ? { lastFiredAt } : {}) });
  if (occurrence.nextFireAt) status.nextFireAt = occurrence.nextFireAt.toISOString();
  status.lastFiredAt = occurrence.lastFiredAt.toISOString();
  if (!occurrence.due) {
    if (cronState?.lastFiredAt !== status.lastFiredAt) await writeGroupCronState({ ...cronInput, lastFiredAt: status.lastFiredAt });
    return { status, written: 0 };
  }

  const due = occurrence.due;
  const covered = groupCoveredLumps(state, group);
  const cycle = buildWeightedCycle(Object.fromEntries(covered.map((name) => [name, config.weights[name] ?? 1])));
  const writeCycle = createCycleWriter({ ...cronInput, cycle, dueQueue, now });
  const pendingDueAts = [...(await dueQueue.list('queued')), ...(await dueQueue.list('running'))]
    .filter(({ item }) => item.groupId === group.id && item.dueAt !== due.toISOString())
    .map(({ item }) => item.dueAt);
  const written = pendingDueAts.length > 0
    ? await coalesceFire({ groupId: group.id, due, lastFiredAt, pendingDueAts, writeCycle, logger })
    : await fireNewCycle({ groupId: group.id, due, weights: config.weights, covered, cycle, writeCycle, logger });
  await writeGroupCronState({ ...cronInput, lastFiredAt: due.toISOString() });
  status.lastFiredAt = due.toISOString();
  return { status, written };
}
