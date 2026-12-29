import {
  appendCommitTrailer,
  commitMessageIncludesMarker,
  type ContextResult,
  execAsync,
  type ExecAsyncFailure,
  type Failure,
  failure,
  shellSingleQuote,
  type Success,
  success,
} from '@lumpcode/core';

import { getGitCommitMessage } from '../getGitCommitMessage';

export type CommitSharedRunReviewFailure = {
  code: 'sharedRunCommitFailed';
  message: string;
};

function gitExecFailureMessage(execFailure: ExecAsyncFailure): string {
  const raw = execFailure.info.stderr;
  if (typeof raw === 'object' && raw !== null && 'stderr' in raw) {
    const stderr = String((raw as { stderr?: unknown }).stderr ?? '').trim();
    if (stderr.length > 0) {
      return stderr;
    }
  }
  return execFailure.message;
}

function sharedReviewCommitMessage(input: {
  lumpName: string;
  contextNames: string[];
  contextResults?: ContextResult[];
}): string {
  const { lumpName, contextNames, contextResults } = input;
  const [onlyContextName] = contextNames;
  const base = contextNames.length === 1
    ? contextResults?.find((entry) => entry.context.name === onlyContextName)?.result.commitMessage?.trim()
    : undefined;
  if (onlyContextName === undefined || !base) {
    return contextNames.map((contextName) => getGitCommitMessage({ lumpName, contextName })).join('\n\n');
  }
  const marker = getGitCommitMessage({ lumpName, contextName: onlyContextName });
  return commitMessageIncludesMarker(base, marker) ? base : appendCommitTrailer({ message: base, trailer: marker });
}

/**
 * One `git add .` + `--allow-empty` commit at `cwd` with every context marker
 * (or a single context's `result.commitMessage` with its marker as a trailer).
 * No push. Failure `sharedRunCommitFailed` carries git stderr.
 */
export async function commitSharedRunReview(input: {
  cwd: string;
  lumpName: string;
  contextNames: string[];
  /** The run's context results: a single context's `result.commitMessage` becomes the commit's base message. */
  contextResults?: ContextResult[];
}): Promise<Success<void> | Failure<CommitSharedRunReviewFailure>> {
  const command = `git add . && git commit --allow-empty -m ${shellSingleQuote(sharedReviewCommitMessage(input))}`;
  const result = await execAsync(command, { cwd: input.cwd });
  if (!result.success) {
    return failure<CommitSharedRunReviewFailure>({
      code: 'sharedRunCommitFailed',
      message: gitExecFailureMessage(result.data),
    });
  }
  return success(undefined);
}
