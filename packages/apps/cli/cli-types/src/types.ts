/** CLI-side lump config shapes (from `@lumpcode/cli` sources). */
export type { AgentCommandModule } from '../../src/types/AgentCommandModule';
export type { AgentOptionsOf } from '../../src/types/AgentOptionsOf';
export type { BaseBranchFn, BaseBranchFnInput } from '../../src/types/BaseBranchFn';
export type { CommandTag } from '../../src/types/CommandTag';
export type { ContextsKitFn } from '../../src/types/ContextsKitFn';
export type { GroupConfig, GroupCron } from '../../src/types/GroupConfig';
export type { LocalConfig } from '../../src/types/LocalConfig';
export type { LumpAgentCommand, LumpAgentConfig, LumpAgentOptions } from '../../src/types/LumpAgentConfig';
export type { LumpJsConfig } from '../../src/types/LumpJsConfig';
export type { MergeObjs } from '../../src/types/MergeObjs';
export type { Mode } from '../../src/types/Mode';
export type { OutputDetail } from '../../src/types/OutputDetail';
export type { PostSetupWorkspaceFnInput } from '../../src/types/PostSetupWorkspaceFnInput';
export type { PostTeardownWorkspaceFn } from '../../src/types/PostTeardownWorkspaceFn';
export type {
  AntigravityAgentPermissions,
  AntigravityPresetOptions,
  ClaudeCodeAgentPermissions,
  ClaudeCodePresetOptions,
  CodexAgentPermissions,
  CodexPresetOptions,
  CopilotAgentPermissions,
  CopilotPresetOptions,
  DshAgentPermissions,
  DshPresetOptions,
  GrokAgentPermissions,
  GrokPresetOptions,
  OpenCodeAgentPermissions,
  OpenCodePresetOptions,
  PresetOptionsByTag,
} from '../../src/types/PresetOptions';
export type { ProjectConfig } from '../../src/types/ProjectConfig';

/** Engine types from `@lumpcode/core`. */
export type {
  Agent,
  AgentCommand,
  AgentCommandFn,
  AgentCommandInput,
  AgentResult,
  AgentSession,
  AsyncFnSuccess,
  BranchFn,
  BranchName,
  CodeBasePath,
  CommitSha,
  Context,
  ContextList,
  ContextName,
  ContextResult,
  ContextResultOutcome,
  Contexts,
  ContextsFn,
  ContextsInput,
  ContextStatus,
  ExtractSuccess,
  FinishBranch,
  FinishContext,
  FinishFn,
  FinishInput,
  FollowupBranch,
  FollowupCloseReason,
  FollowupContext,
  FollowupContexts,
  FollowupFn,
  FollowupInput,
  FollowupState,
  Git,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  JsonObject,
  JsonValue,
  LumpName,
  LumpTrigger,
  LumpVariables,
  Maybe,
  MaybePromise,
  PrepareFn,
  PrepareInput,
  ProjectRoot,
  PromptOptions,
  SessionId,
  SessionLifespan,
  SessionOptions,
  Shell,
  ShellOptions,
  ShellResult,
  Tagged,
  WorkflowFn,
  WorkflowInput,
  WorkflowResult,
  WorkspacePath,
} from '@lumpcode/core';
