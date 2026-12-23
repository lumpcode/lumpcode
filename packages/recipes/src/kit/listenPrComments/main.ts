import type { FollowupBranch, FollowupInput, FollowupState, MaybePromise, WorkspacePath } from '@lumpcode/core';

import type { OpenPrProvider } from '../openPrPostTeardown';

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

/** Polls PR review comments into `handler`. open-pr-once: implemented in the impl stage. */
export function listenPrComments(
  _input: ListenPrCommentsInput,
  _handler: (comment: PrReviewComment) => MaybePromise<void>,
): PrCommentsListener {
  throw new Error('listenPrComments: not implemented');
}
