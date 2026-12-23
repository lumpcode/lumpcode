import type { BranchName, Git, Logger, LumpName, ProjectRoot, WorkspacePath } from '@lumpcode/core';

import type { Mode } from '../../types/Mode';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';

export interface CreateCliGitInput<C = never> {
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  gitLock?: GitCommonDirLockContext;
  lumpName: LumpName;
  mode?: Mode;
  logger: Logger;
  role: 'workflow' | 'followup';
  /** The run's work branch (`lump/<lump>/<suffix>`), refused by `workflow` pushes. */
  workBranch?: BranchName;
  /** The run's pushed branch (`followup` role only; undefined when nothing was pushed). */
  pushedBranch?: BranchName;
  /** Local + on-disk record closure check (`followup` role only; zero network, never acquires git lock). */
  isClosedLocal?: () => Promise<boolean>;
  /** Fresh remote closure check (`followup` role only; runs outside `gitCommonDirLock` right before pushing `pushedBranch`). */
  isClosedRemote?: () => Promise<boolean>;
  /** Extracts context name from `C` when `context` is passed to `commit`. */
  resolveContextName?: (context: C) => string;
}

/** The one CLI `Git` implementation: locked `commit` / `push`, lock-free network in `fetch`, shared-mode dry run. */
export function createCliGit<C = never>(_input: CreateCliGitInput<C>): Git<C> {
  throw new Error('not implemented');
}
