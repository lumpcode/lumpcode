/** CLI-side lump config shapes (from `@lumpcode/cli` sources). */
export type { LumpJsConfig } from '../../src/types/LumpJsConfig';
export type { BaseBranchFn, BaseBranchFnInput } from '../../src/types/BaseBranchFn';
export type { AgentCommandModule } from '../../src/types/AgentCommandModule';
export type { AgentOptionsOf } from '../../src/types/AgentOptionsOf';
export type { CommandTag } from '../../src/types/CommandTag';
export type { LocalConfig } from '../../src/types/LocalConfig';
export type { Mode } from '../../src/types/Mode';
export type { OutputDetail } from '../../src/types/OutputDetail';
export type { LumpAgentCommand, LumpAgentConfig, LumpAgentOptions } from '../../src/types/LumpAgentConfig';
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
export type { GroupConfig, GroupCron } from '../../src/types/GroupConfig';
export type { PostSetupWorkspaceFnInput } from '../../src/types/PostSetupWorkspaceFnInput';
export type { PostTeardownWorkspaceFn } from '../../src/types/PostTeardownWorkspaceFn';
export type { MergeObjs } from '../../src/types/MergeObjs';
export type { ContextsKitFn } from '../../src/types/ContextsKitFn';

/** Engine types from `@lumpcode/core`. */
export type {
  AsyncFnSuccess,
  BranchFn,
  CodeBasePath,
  Context,
  ContextList,
  ContextStatus,
  Contexts,
  ContextsFn,
  ContextsInput,
  ExtractSuccess,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  JsonObject,
  JsonValue,
  LumpTrigger,
  LumpVariables,
  Maybe,
  MaybePromise,
  Agent,
  AgentCommand,
  AgentCommandFn,
  AgentCommandInput,
  AgentResult,
  AgentSession,
  ContextResult,
  ContextResultOutcome,
  PromptOptions,
  SessionOptions,
  SessionLifespan,
  Shell,
  ShellOptions,
  ShellResult,
  WorkflowFn,
  WorkflowInput,
  WorkflowResult,
} from '@lumpcode/core';
