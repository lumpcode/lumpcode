import * as fs from 'node:fs/promises';

import { nodeErrnoCode } from '@lumpcode/core';
import { Cron } from 'croner';

import type { GroupCron } from '../../types/GroupConfig';
import type { DueItemId } from '../../types/TaggedIds';
import { groupCronStatePath } from '../workerPaths';
import { writeJsonFile } from '../writeJsonFile';

/** `groups/<id>.cron.json`: the last cron occurrence fired (its scheduled time, not the write time). */
export type GroupCronState = {
  version: 1;
  lastFiredAt: string;
};

const DUE_ITEM_ID_PATTERN = /^cron-[A-Za-z0-9_-]+-\d{8}T\d{6}Z-\d+$/;

function isDueItemId(value: string): value is DueItemId {
  return DUE_ITEM_ID_PATTERN.test(value);
}

type GroupCronStateInput = { globalConfigFolderPath: string; projectName: string; groupId: string };

/** The group's cron state; `undefined` when missing or unreadable (a new group). */
export async function readGroupCronState(input: GroupCronStateInput): Promise<GroupCronState | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(groupCronStatePath(input), 'utf8')) as Partial<GroupCronState>;
    if (typeof parsed.lastFiredAt !== 'string' || Number.isNaN(Date.parse(parsed.lastFiredAt))) return undefined;
    return { version: 1, lastFiredAt: parsed.lastFiredAt };
  } catch (error) {
    if (error instanceof SyntaxError || nodeErrnoCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

/** Writes the cron state atomically (temp file in the same folder, then rename). The tick is the only writer. */
export async function writeGroupCronState(input: GroupCronStateInput & { lastFiredAt: string }): Promise<void> {
  const data: GroupCronState = { version: 1, lastFiredAt: input.lastFiredAt };
  const written = await writeJsonFile({ filePath: groupCronStatePath(input), data, pretty: true, trailingNewline: true, mkdir: true });
  if (!written.success) throw new Error(written.data);
}

/** Catch-up never walks more than this far back: older history fires once like any missed span. */
const MAX_CATCH_UP_MS = 366 * 24 * 60 * 60 * 1000;

export type DueCronOccurrence = {
  /** The occurrence to fire now (the latest one at or before `now`), if any. */
  due?: Date;
  /** The `lastFiredAt` to keep when nothing fires: `now` for a new group, clamped when in the future. */
  lastFiredAt: Date;
  /** The next occurrence after `due` (or after `lastFiredAt`), for `OrchestratorStatus`. */
  nextFireAt?: Date;
};

/**
 * Whether a group's cron is due, with a paused croner `Cron`: due when the next
 * occurrence after `lastFiredAt` is past. Several missed occurrences fire once, as the latest;
 * a new group (no `lastFiredAt`) starts at `now` and fires nothing; a `lastFiredAt` in the
 * future is clamped to `now`.
 */
export function dueCronOccurrence(input: { cron: Required<GroupCron>; lastFiredAt?: Date; now: Date }): DueCronOccurrence {
  const { now } = input;
  const cron = new Cron(input.cron.expression, { paused: true, timezone: input.cron.timezone });
  const after = (date: Date) => cron.nextRun(date) ?? undefined;
  if (input.lastFiredAt === undefined || Number.isNaN(input.lastFiredAt.getTime())) {
    return { lastFiredAt: now, ...optionalNext(after(now)) };
  }
  const lastFiredAt = input.lastFiredAt.getTime() > now.getTime() ? now : input.lastFiredAt;
  const due = latestOccurrence({ after, from: Math.max(lastFiredAt.getTime(), now.getTime() - MAX_CATCH_UP_MS), now: now.getTime() });
  return { lastFiredAt: due ?? lastFiredAt, ...(due ? { due } : {}), ...optionalNext(after(due ?? now)) };
}

/**
 * The latest occurrence in `(from, now]`, by binary search on the start point: `next(t) <= now`
 * holds for every `t` before that occurrence and fails from it on. About 40 `nextRun` calls,
 * where walking each missed occurrence froze the process (a seconds cron down a year: millions).
 */
function latestOccurrence(input: { after: (date: Date) => Date | undefined; from: number; now: number }): Date | undefined {
  const firesBy = (t: number) => {
    const next = input.after(new Date(t));
    return next !== undefined && next.getTime() <= input.now;
  };
  if (!firesBy(input.from)) return undefined;
  let low = input.from;
  let high = input.now;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (firesBy(mid)) low = mid;
    else high = mid;
  }
  return input.after(new Date(low));
}

function optionalNext(next: Date | undefined): { nextFireAt?: Date } {
  return next ? { nextFireAt: next } : {};
}

/** `20261213T100000Z`: an ISO time without `.`, `:` or `-`, safe in ids and file names. */
export function compactUtcTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

/** `cron-<group>-<firedAt as 20261213T100000Z>-<cyclePosition>`: derived from the occurrence, so a re-fire finds it. */
export function dueItemId(groupId: string, firedAt: Date, cyclePosition: number): DueItemId {
  const id = `cron-${groupId}-${compactUtcTime(firedAt)}-${cyclePosition}`;
  if (!isDueItemId(id)) {
    throw new Error(`Generated an invalid DueItemId: ${id}`);
  }
  return id;
}
