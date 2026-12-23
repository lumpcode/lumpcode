import {
  addAllAndCommit,
  assertGitCommitMessage,
  assertGitPushBranch,
  type BranchName,
  formatFollowupCommitMessage,
  type Git,
  gitFetchArgs,
  gitPushArgs,
  type Logger,
  type LumpName,
  type ProjectRoot,
  resolveWorkflowPushTarget,
  runGitOrThrow,
  type WorkspacePath,
} from '@lumpcode/core';

import type { Mode } from '../../types/Mode';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { DEFAULT_GIT_NETWORK_TIMEOUT_MS, refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';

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

function lockErrorMessage(data: string | { message: string }): string {
  return typeof data === 'string' ? data : data.message;
}

/** The one CLI `Git` implementation: locked `commit` / `push`, lock-free network in `fetch`, shared-mode dry run. */
export function createCliGit<C = never>(input: CreateCliGitInput<C>): Git<C> {
  const { workspacePath: cwd, gitLock, logger, role } = input;
  const followup = role === 'followup';

  async function underLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!gitLock) return fn();
    const locked = await withGitCommonDirLock({ lock: { ...gitLock, gitCwd: cwd }, fn });
    if (!locked.success) throw new Error(lockErrorMessage(locked.data));
    return locked.data;
  }

  function commitMessage(message: string, context: C | undefined): string {
    if (!followup || context === undefined) return message;
    if (!input.resolveContextName) throw new Error('git.commit received a context but cannot resolve its name');
    return formatFollowupCommitMessage({
      message,
      lumpName: input.lumpName,
      contextName: input.resolveContextName(context),
    });
  }

  async function pushTarget(to: string | undefined): Promise<BranchName> {
    if (!followup) return resolveWorkflowPushTarget({ to, workBranch: input.workBranch });
    const target = to ?? input.pushedBranch;
    if (target === undefined) throw new Error('git.push requires "to" when the run pushed nothing');
    assertGitPushBranch(target);
    if (target === input.pushedBranch) {
      // Local first (no network); the remote check runs outside the lock, right before pushing.
      const closed = (await input.isClosedLocal?.()) || (await input.isClosedRemote?.());
      if (closed) throw new Error(`Cannot push to "${target}": followup is closed`);
    }
    return target;
  }

  return {
    fetch: async (refs) => {
      if (refs?.length === 0) return;
      if (!gitLock) {
        await runGitOrThrow({ cwd, args: gitFetchArgs(refs), timeoutMs: DEFAULT_GIT_NETWORK_TIMEOUT_MS });
        return;
      }
      const refreshed = await refreshRemoteTrackingRefs({
        projectRoot: cwd,
        ...(refs ? { branches: refs } : {}),
        gitLock,
      });
      if (!refreshed.success) throw new Error(refreshed.data);
    },
    commit: async ({ message, context }) => {
      if (input.mode === 'shared') {
        logger.warn('git.commit is a no-op in shared mode; working tree left untouched');
        return { committed: false };
      }
      assertGitCommitMessage(message);
      const fullMessage = commitMessage(message, context);
      if (followup && (await input.isClosedLocal?.())) throw new Error('Cannot commit: followup is closed');
      return underLock(() => addAllAndCommit({ cwd, message: fullMessage }));
    },
    push: async (pushInput) => {
      if (input.mode === 'shared') {
        logger.warn('git.push is a no-op in shared mode');
        return;
      }
      const to = await pushTarget(pushInput?.to);
      const args = gitPushArgs({ to, force: pushInput?.force });
      await underLock(() => runGitOrThrow({ cwd, args, timeoutMs: DEFAULT_GIT_NETWORK_TIMEOUT_MS }));
    },
  };
}
