import type { AgentCommandFn, ContextList, LumpVariables, MaybePromise, RunLumpInput, StepVariables, WorkflowFn } from "@lumpcode/core";

import type { AgentCommandModule } from "./AgentCommandModule";
import type { BaseBranchFn } from "./BaseBranchFn";
import type { CommandTag } from "./CommandTag";
import type { ContextMatchFn } from "./ContextMatchFn";
import type { ContextOptionsFn } from "./ContextOptionsFn";
import { FilePath } from "./FilePath";
import type { GetContextListFn } from "./GetContextListFn";
import { MergeObjs } from "./MergeObjs";
import type { PostSetupWorkspaceFn } from "./PostSetupWorkspaceFn";
import type { PostTeardownWorkspaceFn } from "./PostTeardownWorkspaceFn";

/** Variable name → path template (`src/{NAME}.ts`). */
export type ContextListJsonTemplate = Record<string, string>;

/** Inline JSON: a static list, or a path-template map. */
export type ContextListJsonValue = ContextList | ContextListJsonTemplate;

export type LumpJsConfig<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = MergeObjs<Omit<{
    [K in keyof RunLumpInput<V, SV>]?: NonNullable<RunLumpInput<V, SV>[K]> extends Function ? (RunLumpInput<V, SV>[K] | FilePath) : RunLumpInput<V, SV>[K];
}, 
    | 'gitCommitMessageFn' 
    | 'projectRoot' 
    | 'branchFn' 
    | 'baseBranch' 
    | 'setupWorkspaceFn' 
    | 'teardownWorkspaceFn'
    | 'gitAddCommitFn'
    | 'gitPushFn'
    | 'getContextListFn'
    | 'refreshRemoteTrackingRefsFn'
    | 'onCommandOutput'
    | 'workflow'
    | 'createAgent'
>, {
    /**
     * Execution integration branch. Exact string, `BaseBranchFn`, or FilePath to a module.
     * Omit → concrete effective discovery branch. Pattern strings are rejected at resolve.
     */
    baseBranch?: string | BaseBranchFn | FilePath;
    /** Which integration line this lump is discovered and scheduled on (defaults to primary). Exact or git-glob. */
    discoveryBranch?: string;
    /**
     * Discovery rules (exact and/or git-glob). Mutually exclusive with `discoveryBranch`.
     */
    discoveryBranches?: string[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    command?: CommandTag | FilePath | AgentCommandModule<any> | AgentCommandFn<any>;
    contextListJson?: FilePath | ContextListJsonValue;
    contextMatchFn?: FilePath | ContextMatchFn<V>;
    contextOptionsFn?: FilePath | ContextOptionsFn;
    /** Author context list fn (CLI shape with required `discoveryBranch`). */
    getContextListFn?: FilePath | GetContextListFn<V>;
    disabled?: boolean | (() => MaybePromise<boolean>) | FilePath;
    maximumNumberOfConcurrentBranches?: number;
    /** The lump's work: one function per context. A module path loads that file's default export. */
    workflow: FilePath | WorkflowFn<V, SV>;
    /** Limit for the whole workflow. Omitted: the engine default, 2 hours. */
    timeoutMillis?: number;
    keepHistory?: boolean;
    writeTranscripts?: boolean;
    verbose?: boolean;
    /**
     * Dedicated runs only. `true` still builds the branch workspace and runs
     * the workflow, and does not commit or push. Omit or `false` keeps the commit
     * and the push. Shared mode never auto-commits or pushes.
     */
    skipCommitAndPush?: boolean;
    /**
     * After generated checkout/worktree setup. Mutually exclusive with
     * `postSetupWorkspaceCommand`.
     */
    postSetupWorkspaceFn?: FilePath | PostSetupWorkspaceFn<V>;
    /** Shell fragment in the branch workspace. Mutually exclusive with `postSetupWorkspaceFn`. */
    postSetupWorkspaceCommand?: string;
    /**
     * Before generated workspace teardown. Mutually exclusive with
     * `postTeardownWorkspaceCommand`.
     */
    postTeardownWorkspaceFn?: FilePath | PostTeardownWorkspaceFn<V>;
    /** Shell fragment in the branch workspace. Mutually exclusive with `postTeardownWorkspaceFn`. */
    postTeardownWorkspaceCommand?: string;
}>;
