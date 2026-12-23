import type { FollowupBranch, FollowupInput, FollowupState, MaybePromise, WorkspacePath } from '@lumpcode/core';

import type { OpenPrProvider } from '../openPrPostTeardown';
import { listGithubReviewComments } from './github';

const DEFAULT_STATE_KEY = 'listen-pr-comments';
const DEFAULT_POLL_INTERVAL_MS = 60_000;

export type PrReviewComment = {
  id: string;
  body: string;
  commitSha: string;
  path?: string;
  line?: number;
  author: string;
  createdAt: string;
  url: string;
};

export type ListenPrCommentsInput = {
  provider: OpenPrProvider;
  /** Provider-neutral PR/MR id returned by `openPr` (`pr.id`). */
  prId: string;
  branch: FollowupBranch;
  workspacePath: WorkspacePath;
  /** Persists handled comment ids across host restarts. */
  state: FollowupState;
  /** Key in `state`. Default `'listen-pr-comments'`. */
  stateKey?: string;
  /** Poll interval in milliseconds. Default `60_000`. */
  pollIntervalMs?: number;
  /** Stops the polling timer automatically on followup close. */
  onClose?: FollowupInput['onClose'];
  /** Optional sink for transient poll or handler errors. */
  log?: (message: string) => void;
};

export type PrCommentsListener = {
  stop(): void;
};

function listComments(input: ListenPrCommentsInput): Promise<PrReviewComment[]> {
  switch (input.provider) {
    case 'github':
      return listGithubReviewComments({ cwd: input.workspacePath, prId: input.prId });
    default: {
      const _exhaustive: never = input.provider;
      throw new Error(`Unhandled PR provider: ${_exhaustive}`);
    }
  }
}

function byCreation(a: PrReviewComment, b: PrReviewComment): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id, undefined, { numeric: true });
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Polls PR review comments into `handler`, oldest first, without overlapping cycles. A comment id is
 * recorded in `state` once its handler resolves, so restarts skip it and a throwing handler retries.
 * Stops on `stop()`, `onClose`, or once `branch.isClosed()` resolves true.
 */
export function listenPrComments(
  input: ListenPrCommentsInput,
  handler: (comment: PrReviewComment) => MaybePromise<void>,
): PrCommentsListener {
  const { branch, state, stateKey = DEFAULT_STATE_KEY, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS, onClose } = input;
  const log = input.log ?? (() => undefined);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const shouldStop = async () => {
    if (stopped) return true;
    try {
      if (await branch.isClosed()) stop();
    } catch (error) {
      log(`listenPrComments: branch.isClosed() failed: ${errorMessage(error)}`);
    }
    return stopped;
  };

  const handleNewComments = async () => {
    let comments: PrReviewComment[];
    try {
      comments = await listComments(input);
    } catch (error) {
      log(`listenPrComments: poll failed: ${errorMessage(error)}`);
      return;
    }
    const handled = new Set((await state.get<string[]>(stateKey)) ?? []);
    for (const comment of comments.filter((c) => !handled.has(c.id)).sort(byCreation)) {
      if (await shouldStop()) return;
      try {
        await handler(comment);
      } catch (error) {
        log(`listenPrComments: handler failed for comment ${comment.id}: ${errorMessage(error)}`);
        continue;
      }
      handled.add(comment.id);
      await state.set(stateKey, [...handled]);
    }
  };

  const cycle = async () => {
    timer = undefined;
    if (await shouldStop()) return;
    try {
      await handleNewComments();
    } catch (error) {
      log(`listenPrComments: ${errorMessage(error)}`);
    }
    if (!stopped) timer = setTimeout(() => void cycle(), pollIntervalMs);
  };

  onClose?.(() => stop());
  timer = setTimeout(() => void cycle(), 0);
  return { stop };
}
