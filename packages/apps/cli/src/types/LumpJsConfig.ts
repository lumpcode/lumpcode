import type { Contexts, FollowupInput, JsonObject, LumpVariables, MaybePromise, RunLumpInput, WorkflowFn } from '@lumpcode/core';

import type { AgentOptionsOf } from './AgentOptionsOf';
import type { BaseBranchFn } from './BaseBranchFn';
import type { LumpAgentCommand, LumpAgentConfig } from './LumpAgentConfig';
import type { MergeObjs } from './MergeObjs';
import type { PostTeardownWorkspaceFn } from './PostTeardownWorkspaceFn';

/**
 * `FollowupFn` in method syntax: its input is checked bivariantly, so a config typed by its
 * results (`RV`, read back in `contexts[].result`) is still assignable to `LumpJsConfig`.
 */
type LumpFollowupFn<
  V extends LumpVariables,
  RV extends JsonObject,
  CV extends JsonObject,
  AO extends JsonObject,
> = { followup(input: FollowupInput<V, RV, CV, AO>): Promise<void> }['followup'];

export type LumpJsConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = LumpAgentCommand,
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
| 'gitDiscardFn'
| 'contexts'
| 'discoveryBranch'
| 'refreshRemoteTrackingRefsFn'
| 'onCommandOutput'
| 'workflow'
| 'createAgent'
| 'createGit'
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
  /** The lump's agent: default command, model, extraArgs and options (typed by the command). */
  agent?: LumpAgentConfig<C>;
  /** The lump's contexts: a literal list, or a function of `ContextsInput` (`files()` walks the repo on its first call only). */
  contexts: Contexts<CV, V>;
  disabled?: boolean | (() => MaybePromise<boolean>);
  maximumNumberOfConcurrentBranches?: number;
  /** The lump's work: one function per context. */
  workflow: WorkflowFn<V, RV, CV, AgentOptionsOf<C>>;
  /** Runs after a dedicated run, in its own process, until the branch closes. Register listeners and return. */
  followup?: LumpFollowupFn<V, RV, CV, AgentOptionsOf<C>>;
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
