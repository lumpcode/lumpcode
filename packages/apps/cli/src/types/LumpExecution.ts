import type { LumpTrigger } from '@lumpcode/core';

/** A live process as owner checks read it: the pid alone can be reused, the start id cannot. */
type ProcessOwner = { pid: number; startId: string };

/**
 * A resolved unit of execution: one lump, one discovery branch, the contexts reserved for it.
 * One file in the execution queue (`queues/execution/`); `queued/` and `running/` files reserve.
 */
export type LumpExecution = {
    version: 1;
    /** `le-<random>`, `[A-Za-z0-9_-]`. */
    id: string;
    createdAt: string;
    /** The due item it fills; absent for `lumpcode run`. */
    dueItemId?: string;
    /** The executor calls the context sourcing with it. */
    trigger: LumpTrigger;
    groupId?: string;
    lumpName: string;
    discoveryBranch: string;
    /** Trace: the discovery branch sha the planner read. */
    plannedSha: string;
    baseBranch: string;
    /** Reserved, in planned run order. */
    contextNames: string[];
    /** Work branch `lump/<lump>/<branchSuffix>`, execution worktree `.lumpcode/worktrees/<work branch>/`. */
    branchSuffix: string;
};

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
