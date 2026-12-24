import type { Context, LumpTrigger } from '@lumpcode/core';

import type { AuthoringPackageEntry } from '../utils/lumpAuthoringPackages';
import type { ContextStatusRecord } from './ContextStatusRecord';

/** What a branch discovery child reads: one branch, the lumps to load there and their triggers. */
export type BranchDiscoveryInput = {
  branch: string;
  lumps: Array<{ lumpName: string; triggers: LumpTrigger[] }>;
  /**
     * The pool size the planner runs children for (`maxDiscoveryWorktrees`, default the
     * orchestrator's `maxParallelRun`, a `start --maxParallelRun` included). Default: from
     * `local.json` alone (`lumpcode run`).
     */
  maxDiscoveryWorktrees?: number;
};

/** The slot could not be brought to the branch: its lines are not ready. */
export type BranchMoveFailure = {
  ok: false;
  branch: string;
  stage: 'fetch' | 'reset' | 'envFiles' | 'refreshCommand' | 'timeout';
  error: string;
};

/** One lump on one discovery branch (a line), as branch discovery read it. */
export type DiscoveredLine = {
  lumpName: string;
  discoveryBranch: string;
  /** Becomes `LumpExecution.plannedSha`. */
  sha: string;
  trigger: LumpTrigger;
  baseBranch: string;
  /** `toDo`, `dependsOnContexts` finished, best priority (lowest) first. */
  contexts: Context[];
  /** Config or contexts failed: the line is skipped. */
  error?: string;
  /** Index of the first lump discovery rule matching the branch: ties between lines go to the lower one. */
  discoveryRuleIndex?: number;
  /** From the lump config, read in the child (the planner loads no user code). */
  numberOfContextsPerBranch?: number;
  maximumNumberOfConcurrentBranches?: number;
  maxParallelRuns?: number;
};

export type BranchDiscoveryLines = {
  ok: true;
  branch: string;
  sha: string;
  moved: boolean;
  lines: DiscoveredLine[];
  /**
     * Lumps that gave no line, and why: disabled, or the branch is not one of their discovery
     * branches. `dynamic`: a `disabled` function decided it, so it runs again on the next read
     * (the planner does not cache the skip by sha).
     */
  skipped?: Array<{ lumpName: string; reason: 'disabled' | 'notDiscoveryBranch'; message: string; dynamic?: true }>;
};

export type BranchDiscoveryResult = BranchMoveFailure | BranchDiscoveryLines;

/**
 * Dedicated-mode inspection through the branch discovery child: `lump-plan`,
 * `lump-status` and `context-status` read one lump at its discovery branch on a slot.
 * `explicitBranch: false` lets the child answer `redirect` when the lump's first discovery
 * branch is another one; the caller asks again there.
 */
export type BranchInspectInput = {
  branch: string;
  explicitBranch: boolean;
  lumpName: string;
  read:
    | { kind: 'plan'; depth: 'validate' | 'contexts' | 'plan'; todoOnly?: boolean; contextName?: string }
    | { kind: 'status' }
    | { kind: 'contextStatus'; contextName: string; setToFinished?: boolean };
};

export type BranchInspectResult =
  | BranchMoveFailure
  | { ok: true; branch: string; sha: string; redirect: string }
  | {
    ok: true;
    branch: string;
    sha: string;
    /** `plan`: the `PlanLumpOutput`. */
    plan?: unknown;
    /** `plan`: authoring packages the config imported when the child loaded it (`lump-plan`). */
    authoringPackages?: AuthoringPackageEntry[];
    /** `status` / `contextStatus`: the lump's status record. */
    record?: ContextStatusRecord;
    error?: string;
  };
