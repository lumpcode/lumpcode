import type { Context } from '@lumpcode/core';

import type { DiscoveredLine } from './BranchDiscovery';

/**
 * One lump's turn in a group's cycle (decisions 3, 4a): "lump X of group G is due since dueAt".
 * Not work yet: the planner turns it into one LumpExecution, or ends it nothingToDo.
 */
export type DueItem = {
  version: 1;
  /** `cron-<group>-<dueAt as 20261213T100000Z>-<cyclePosition>`. */
  id: string;
  createdAt: string;
  trigger: 'cron';
  /** The scheduled occurrence; batch order: dueAt, groupId, cyclePosition. */
  dueAt: string;
  groupId: string;
  lumpName: string;
  /** Place in the group's interleaved cycle (weights 3 and 1: a0, a1, b2, a3). */
  cyclePosition: number;
};

export type DueItemResult = {
  /** An orphaned due item is re-queued, never completed as orphaned. */
  status: 'planned' | 'nothingToDo' | 'cancelled';
  finishedAt: string;
  /** Set when planned. */
  lumpExecutionId?: string;
  message?: string;
};

export type DueItemFile = DueItem & {
  result?: DueItemResult;
};

/** One LumpExecution to come for a lump: one line and up to numberOfContextsPerBranch contexts. */
export type PlanningQueueEntry = {
  line: DiscoveredLine;
  contexts: Context[];
};

/** A lump's next LumpExecutions, in order (decisions 4, 12). In memory only. */
export type PlanningQueue = PlanningQueueEntry[];
