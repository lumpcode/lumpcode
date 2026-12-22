import type { ContextList } from './ContextList';
import type { ContextResult } from './ContextResult';
import type { BranchName, WorkspacePath } from './Tagged';

export interface GitAndWorkspaceFnsInput {
  baseBranch: BranchName;
  branchName: BranchName;
  contextList: ContextList;
  workspacePath: WorkspacePath;
  /** Setup: []. Workspace teardown: one result per context run, in run order. */
  contextResults: ContextResult[];
}
