import type { Failure, Success } from '@lumpcode/core';
import { execAsync, failure, isContextName, shellSingleQuote, success } from '@lumpcode/core';

import { getContextStatus } from '../getContextStatus';
import { getGitCommitMessage } from '../getGitCommitMessage';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';

export async function setContextToFinishedStatus(input: {
  projectRoot: string;
  contextName: string;
  lumpName: string;
  baseBranch: string;
  /** Dedicated mode: the push runs under the git lock, like every push beside the worker. */
  gitLock?: GitCommonDirLockContext;
}): Promise<Success<void> | Failure<string>> {
  const { projectRoot, contextName, lumpName, baseBranch } = input;
  // The marker match stops at the first character outside `[A-Za-z0-9_-]`: `LUMP: l - a.b` would finish context `a`.
  if (!isContextName(contextName)) {
    return failure(`Invalid context name "${contextName}": use only letters, digits, underscores (_), and hyphens (-).`);
  }

  const currentStatus = await getContextStatus({ contextName, projectRoot, lumpName, baseBranch });
  if (currentStatus === 'finished') {
    return success(undefined);
  }

  const remoteRef = `origin/${baseBranch}`;
  const tipResult = await execAsync(
    `git rev-parse --verify --quiet ${shellSingleQuote(remoteRef)}`,
    { cwd: projectRoot },
  );
  if (!tipResult.success) {
    return failure(`Remote branch "${remoteRef}" does not exist`);
  }
  const parent = tipResult.data.stdout.trim();

  const treeResult = await execAsync(
    `git rev-parse ${shellSingleQuote(`${parent}^{tree}`)}`,
    { cwd: projectRoot },
  );
  if (!treeResult.success) {
    return failure(`Failed to read tree of "${remoteRef}": ${treeResult.data.message}`);
  }
  const tree = treeResult.data.stdout.trim();

  const commitMessage = getGitCommitMessage({ contextName, lumpName });
  const commitResult = await execAsync(
    `git commit-tree ${shellSingleQuote(tree)} -p ${shellSingleQuote(parent)} -m ${shellSingleQuote(commitMessage)}`,
    { cwd: projectRoot },
  );
  if (!commitResult.success) {
    return failure(`Failed to create marker commit "${commitMessage}": ${commitResult.data.message}`);
  }
  const commitSha = commitResult.data.stdout.trim();
  if (commitSha.length === 0) {
    return failure(`Failed to create marker commit "${commitMessage}": empty commit id`);
  }

  const push = async (): Promise<Success<unknown> | Failure<string>> => {
    const result = await execAsync(`git push origin ${shellSingleQuote(`${commitSha}:refs/heads/${baseBranch}`)}`, { cwd: projectRoot });
    return result.success ? result : failure(result.data.message);
  };
  const pushResult = input.gitLock
    ? await withGitCommonDirLock({ lock: { ...input.gitLock, gitCwd: projectRoot }, fn: push })
    : await push();
  if (!pushResult.success) {
    return failure(`Failed to push base branch "${baseBranch}": ${pushResult.data}`);
  }

  return success(undefined);
}
