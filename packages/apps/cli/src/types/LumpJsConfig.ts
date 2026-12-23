import type {
  Contexts,
  FinishInput,
  FollowupInput,
  JsonObject,
  JsonValue,
  LumpVariables,
  MaybePromise,
  PrepareInput,
  RunLumpInput,
  WorkflowInput,
  WorkflowResult,
} from '@lumpcode/core';

import type { AgentOptionsOf } from './AgentOptionsOf';
import type { BaseBranchFn } from './BaseBranchFn';
import type { LumpAgentCommand, LumpAgentConfig } from './LumpAgentConfig';
import type { MergeObjs } from './MergeObjs';
import type { PostTeardownWorkspaceFn } from './PostTeardownWorkspaceFn';

/**
 * Method syntax checks input parameters bivariantly, so a config refined with `<V, RV, CV, C, P, FR>`
 * stays assignable to `LumpJsConfig`.
 */
type LumpPrepareFn<
  V extends LumpVariables,
  CV extends JsonObject,
  P,
> = { prepare(input: PrepareInput<V, CV>): MaybePromise<P> }['prepare'];

type LumpWorkflowFn<
  V extends LumpVariables,
  RV extends JsonObject,
  CV extends JsonObject,
  AO extends JsonObject,
  P,
> = { workflow(input: WorkflowInput<V, CV, AO, P>): Promise<WorkflowResult<RV> | void> }['workflow'];

type LumpFinishFn<
  V extends LumpVariables,
  RV extends JsonObject,
  CV extends JsonObject,
  P,
  FR extends JsonValue,
> = { finish(input: FinishInput<V, RV, CV, P>): MaybePromise<FR | undefined | void> }['finish'];

type LumpFollowupFn<
  V extends LumpVariables,
  RV extends JsonObject,
  CV extends JsonObject,
  AO extends JsonObject,
  FR extends JsonValue,
> = { followup(input: FollowupInput<V, RV, CV, AO, FR>): Promise<void> }['followup'];

export type LumpJsConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = LumpAgentCommand,
  P = void,
  FR extends JsonValue = JsonValue,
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
| 'prepare'
| 'workflow'
| 'finish'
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
  /** Runs once per batch after workspace setup and before the workflow loop. Its return value is passed as `prepareResult` to `workflow` and `finish`. */
  prepare?: LumpPrepareFn<V, CV, P>;
  /** The lump's work: one function per context. */
  workflow: LumpWorkflowFn<V, RV, CV, AgentOptionsOf<C>, P>;
  /** Runs once per batch in `finally` after the workflow loop and push, before teardown / followup handover. */
  finish?: LumpFinishFn<V, RV, CV, P, FR>;
  /** Runs after a dedicated run, in its own process, until the branch closes. Register listeners and return. */
  followup?: LumpFollowupFn<V, RV, CV, AgentOptionsOf<C>, FR>;
  /** Limit for the whole workflow (and `prepare`). Omitted: the engine default, 2 hours. */
  timeoutMillis?: number;
  /** Limit for `finish`. Omitted: 5 minutes. */
  finishTimeoutMillis?: number;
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
