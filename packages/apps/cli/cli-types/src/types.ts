/** CLI-side lump config shapes (from `@lumpcode/cli` sources). */
export type { LumpJsConfig } from '../../src/types/LumpJsConfig';
export type { BaseBranchFn, BaseBranchFnInput } from '../../src/types/BaseBranchFn';
export type { ContextMatchFn } from '../../src/types/ContextMatchFn';
export type { ContextOptionsFn } from '../../src/types/ContextOptionsFn';
export type { AgentCommandModule } from '../../src/types/AgentCommandModule';
export type { CommandTag } from '../../src/types/CommandTag';
/** Author-facing list fn (requires concrete `discoveryBranch`); core engine shape is unchanged. */
export type {
  GetContextListFn,
  GetContextListFnInput,
} from '../../src/types/GetContextListFn';
export type { LocalConfig } from '../../src/types/LocalConfig';
export type { Mode } from '../../src/types/Mode';
export type { OutputDetail, OutputDetailVariables } from '../../src/types/OutputDetail';
export type { ProjectConfig } from '../../src/types/ProjectConfig';
export type { GroupConfig, GroupCron } from '../../src/types/GroupConfig';
export type { PostSetupWorkspaceFn } from '../../src/types/PostSetupWorkspaceFn';
export type { PostSetupWorkspaceFnInput } from '../../src/types/PostSetupWorkspaceFnInput';
export type { PostTeardownWorkspaceFn } from '../../src/types/PostTeardownWorkspaceFn';
export type { FilePath } from '../../src/types/FilePath';
export type { FilePathOrString } from '../../src/types/FilePathOrString';
export type { MergeObjs } from '../../src/types/MergeObjs';

/** Engine types from `@lumpcode/core`. */
export type {
  AsyncFnSuccess,
  BranchFn,
  CodeBasePath,
  Context,
  ContextList,
  ContextRunState,
  ContextStatus,
  ExtractSuccess,
  GetContextListFnOutput,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  JsonObject,
  JsonValue,
  LumpVariables,
  Maybe,
  MaybePromise,
  SetupFn,
  TeardownFn,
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
  Shell,
  ShellOptions,
  ShellResult,
  WorkflowFn,
  WorkflowInput,
  WorkflowResult,
} from '@lumpcode/core';
