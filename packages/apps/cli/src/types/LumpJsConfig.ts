import type { AgentCommandFn, ContextList, Contexts, LumpVariables, MaybePromise, RunLumpInput, JsonObject, WorkflowFn } from "@lumpcode/core";

import type { AgentCommandModule } from "./AgentCommandModule";
import type { BaseBranchFn } from "./BaseBranchFn";
import type { CommandTag } from "./CommandTag";
import type { ContextMatchFn } from "./ContextMatchFn";
import type { ContextOptionsFn } from "./ContextOptionsFn";
import type { GetContextListFn } from "./GetContextListFn";
import { MergeObjs } from "./MergeObjs";
import type { PostTeardownWorkspaceFn } from "./PostTeardownWorkspaceFn";

/** Variable name → path template (`src/{NAME}.ts`). */
export type ContextListJsonTemplate = Record<string, string>;

/** Inline JSON: a static list, or a path-template map. */
export type ContextListJsonValue = ContextList | ContextListJsonTemplate;

export type LumpJsConfig<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
    CV extends JsonObject = JsonObject,
> = MergeObjs<Omit<{
    [K in keyof RunLumpInput<V, RV>]?: RunLumpInput<V, RV>[K];
}, 
    | 'gitCommitMessageFn' 
    | 'projectRoot' 
    | 'branchFn' 
    | 'baseBranch' 
    | 'setupWorkspaceFn' 
    | 'teardownWorkspaceFn'
    | 'gitAddCommitFn'
    | 'gitPushFn'
    | 'contexts'
    | 'discoveryBranch'
    | 'refreshRemoteTrackingRefsFn'
    | 'onCommandOutput'
    | 'workflow'
    | 'createAgent'
>, {
    /**
     * Execution integration branch. Exact string or `BaseBranchFn`.
     * Omit → concrete effective discovery branch. Pattern strings are rejected at resolve.
     */
    baseBranch?: string | BaseBranchFn;
    /** Which integration line this lump is discovered and scheduled on (defaults to primary). Exact or git-glob. */
    discoveryBranch?: string;
    /**
     * Discovery rules (exact and/or git-glob). Mutually exclusive with `discoveryBranch`.
     */
    discoveryBranches?: string[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    command?: CommandTag | AgentCommandModule<any> | AgentCommandFn<any>;
    /**
     * The lump's contexts: a literal list, or a function of `ContextsInput` (`files()` walks the
     * repo on its first call only). Optional while the old sourcing fields below still work.
     */
    contexts?: Contexts<CV, V>;
    contextListJson?: string | ContextListJsonValue;
    contextMatchFn?: ContextMatchFn<V>;
    contextOptionsFn?: ContextOptionsFn;
    /** Author context list fn (CLI shape with required `discoveryBranch`). */
    getContextListFn?: GetContextListFn<V>;
    disabled?: boolean | (() => MaybePromise<boolean>);
    maximumNumberOfConcurrentBranches?: number;
    /** The lump's work: one function per context. */
    workflow: WorkflowFn<V, RV, CV>;
    /** Limit for the whole workflow. Omitted: the engine default, 2 hours. */
    timeoutMillis?: number;
    keepHistory?: boolean;
    writeTranscripts?: boolean;
    verbose?: boolean;
    /**
     * Before generated workspace teardown. Mutually exclusive with
     * `postTeardownWorkspaceCommand`.
     */
    postTeardownWorkspaceFn?: PostTeardownWorkspaceFn<V>;
    /** Shell fragment in the branch workspace. Mutually exclusive with `postTeardownWorkspaceFn`. */
    postTeardownWorkspaceCommand?: string;
}>;
