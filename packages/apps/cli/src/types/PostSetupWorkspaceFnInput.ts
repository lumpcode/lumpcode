import type { BranchName, ContextList, ContextResult, LumpVariables, ProjectRoot, WorkspacePath } from '@lumpcode/core';

export type PostSetupWorkspaceFnInput<V extends LumpVariables = LumpVariables> = {
  baseBranch: BranchName;
  branchName: BranchName;
  contextList: ContextList;
  /** One result per context run on this branch, in run order. `postTeardownWorkspaceCommand` does not receive this. */
  contextResults: ContextResult[];
  /** Branch workspace. Already prepared on a real run. Read-only. */
  workspacePath: WorkspacePath;
  executionWorkspacePath: WorkspacePath;
  projectRoot: ProjectRoot;
  lumpVariables: V;
};
