import type { Context } from './Context';
import type { LumpVariables } from './LumpVariables';
import type { BranchName } from './Tagged';

export type GitCommitMessageFnInput<V extends LumpVariables = LumpVariables> = {
  context: Context;
  lumpVariables: V;
  baseBranch: BranchName;
};

export type GitCommitMessageFn<V extends LumpVariables = LumpVariables> = (
  input: GitCommitMessageFnInput<V>,
) => string;
