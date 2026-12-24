import { type Context, type LumpTrigger, validateContexts } from '@lumpcode/core';
import * as z from 'zod';

/** A live process as owner checks read it: the pid alone can be reused, the start id cannot. */
type ProcessOwner = { pid: number; startId: string };

const contextsSchema = z.custom<Context[]>(() => true).superRefine((value, ctx) => {
  const checked = validateContexts(value);
  if (!checked.success) ctx.addIssue({ code: 'custom', message: checked.data });
});

/**
 * Schema for a resolved unit of execution: one lump, one discovery branch, the contexts reserved
 * for it. One file in the execution queue (`queues/execution/`); `queued/` and `running/` files
 * reserve. `LumpExecution` is inferred from this schema so runtime validation and types stay in sync.
 */
export const lumpExecutionSchema = z.object({
  version: z.literal(1),
  /** `le-<random>`, `[A-Za-z0-9_-]`. */
  id: z.string().min(1),
  createdAt: z.string().min(1),
  /** The due item it fills; absent for `lumpcode run`. */
  dueItemId: z.string().min(1).optional(),
  /** What asked for the work (`'cron'` or `'run'`). */
  trigger: z.enum(['cron', 'run']) satisfies z.ZodType<LumpTrigger>,
  groupId: z.string().min(1).optional(),
  lumpName: z.string().min(1),
  discoveryBranch: z.string().min(1),
  /** Trace: the discovery branch sha the planner read. */
  plannedSha: z.string().min(1),
  baseBranch: z.string().min(1),
  /** Reserved, in planned run order. */
  contextNames: z.array(z.string().min(1)),
  /** Planned contexts (name, JSON variables, options) from discovery, in run order. */
  contexts: contextsSchema,
  /** Work branch `lump/<lump>/<branchSuffix>`, execution worktree `.lumpcode/worktrees/<work branch>/`. */
  branchSuffix: z.string().min(1),
});

export type LumpExecution = z.infer<typeof lumpExecutionSchema>;

export type LumpExecutionResult = {
  /** `nothingToDo` also covers a batch whose contexts all returned `push: false`. */
  status: 'pushed' | 'nothingToDo' | 'failed' | 'cancelled' | 'cancelledAfterPush' | 'orphaned';
  finishedAt: string;
  /** The latest discovery branch sha the executor loaded. */
  executedSha?: string;
  ranContexts?: string[];
  /** Reserved contexts that failed validation. */
  droppedContexts?: { name: string; reason: string }[];
  /** The work branch, `lump/<lump>/<branchSuffix>`. */
  branch?: string;
  pushedAt?: string;
  message?: string;
};

/**
 * Cleanup data of a running executor, in its own `running/` file only. The executor is the only
 * writer and rewrites the whole file on each change; `killExecutionLeftovers` reads it.
 */
export type ExecutorLeftovers = {
  /** Removed by `killExecutionLeftovers` only if its lock reason still names the LumpExecution. */
  worktreePath: string;
  /** Agent and `shell` calls in progress. */
  calls: Array<{ pgid: number; startId: string } | { scope: string }>;
};

export type LumpExecutionFile = LumpExecution & {
  leftovers?: ExecutorLeftovers;
  result?: LumpExecutionResult;
};

/** `git worktree lock --reason '<json>'` on an execution worktree: ownership only, never a reservation. */
export type WorktreeLockReason = ProcessOwner & {
  lumpExecutionId: string;
};
