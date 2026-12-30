import type {
  Failure,
  Success,
} from '@lumpcode/core';
import {
  execAsync,
  failure,
  GIT_LOG_HASH_BODY_FORMAT,
  parseGitLogHashBodyRecords,
  shellSingleQuote,
  success,
} from '@lumpcode/core';

import { globalConfigFolderPath as defaultGlobalConfigFolderPath } from '../../constants/globalConfigFolderPath';
import type { ContextStatusRecord } from '../../types';
import { contextNamesAfterLumpPrefix } from '../contextNamesAfterLumpPrefix';
import { getContextStatuses } from '../getContextStatus';
import { getGitCommitMessage, getLumpCommitPrefixForLump } from '../getGitCommitMessage';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolveBranchPrefixForProject } from '../resolveBranchPrefix';

export async function buildContextStatusRecord(input: {
  projectRoot: string;
  lumpName: string;
  baseBranch: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
  /** Work-branch namespace; default from `resolveBranchPrefixForProject` after the fetch. */
  branchPrefix?: string;
}): Promise<Success<ContextStatusRecord> | Failure<string>> {
  const { projectRoot, lumpName, baseBranch } = input;
  const globalConfigFolderPath = input.globalConfigFolderPath ?? defaultGlobalConfigFolderPath;

  const fetchResult = await refreshRemoteTrackingRefs({
    projectRoot,
    gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait' },
  });
  if (!fetchResult.success) {
    return failure(`Failed to fetch from remote: ${fetchResult.data}`);
  }
  const branchPrefix = input.branchPrefix ?? await resolveBranchPrefixForProject({ projectRoot });

  const lumpPrefix = getLumpCommitPrefixForLump({ lumpName });

  const logResult = await execAsync(
    `git log --remotes=origin -F --grep=${shellSingleQuote(lumpPrefix)} --format=${shellSingleQuote(GIT_LOG_HASH_BODY_FORMAT)}`,
    { cwd: projectRoot },
  );
  if (!logResult.success) {
    return failure(`Failed to list lump commits: ${logResult.data.message}`);
  }

  const seen = new Set<string>();
  const matches: { hash: string; contextName: string }[] = [];

  for (const { hash, message } of parseGitLogHashBodyRecords(logResult.data.stdout)) {
    for (const contextName of contextNamesAfterLumpPrefix(message, lumpPrefix)) {
      if (seen.has(contextName)) continue;
      seen.add(contextName);
      matches.push({ hash, contextName });
    }
  }

  const statuses = await getContextStatuses({
    projectRoot,
    lumpName,
    baseBranch,
    contextNames: matches.map((m) => m.contextName),
    skipRefresh: true,
  });

  const record: ContextStatusRecord = {};

  for (const { hash, contextName } of matches) {
    const status = statuses.get(contextName) ?? 'toDo';

    const branchesResult = await execAsync(
      `git branch -r --contains ${hash} --format=${shellSingleQuote('%(refname:short)')}`,
      { cwd: projectRoot },
    );

    const remoteBranchPrefix = `origin/${branchPrefix}`;
    const branchName = branchesResult.success
      ? branchesResult.data.stdout
        .split('\n')
        .map((b: string) => b.trim())
        .filter((b: string) => b.startsWith(remoteBranchPrefix))
        .map((b: string) => b.slice('origin/'.length))[0] ?? ''
      : '';

    record[contextName] = {
      status,
      contextName,
      branchName,
      commitMessage: getGitCommitMessage({ contextName, lumpName }),
    };
  }

  return success(record);
}
