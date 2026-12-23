import type { ContextResult, Failure, Logger, Success } from '@lumpcode/core';

import type { LumpExecution } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';

export type HandoverFollowupInput = {
  lumpExecution: LumpExecution;
  resolved: ResolvedProjectLocalConfig;
  branch: string;
  worktreePath: string;
  contextResults: ContextResult[];
  /** At least one context pushed: the followup continues from `origin/<branch>`, else from the base branch. */
  pushed: boolean;
  executedSha: string;
  logger: Logger;
  globalConfigFolderPath: string;
  projectRoot: string;
};

/** Hands the run's worktree over to a followup host. `handedOver: true`: the executor keeps the worktree. */
export type HandoverFollowupFn = (input: HandoverFollowupInput) => Promise<Success<{ handedOver: boolean }> | Failure<string>>;

/** What `execute` learned once `runLump` succeeded: whether the lump has a `followup` and how each context ended. */
export type HandoverCandidate = { hasFollowup: boolean; contextResults: ContextResult[] };

/**
 * Calls `handoverFollowup` when the run is eligible: the lump has a function `followup`, at least
 * one context ran and every one ended `pushed` or `notPushed`, the run was not cancelled, and not
 * on Windows (warned there). Returns whether the worktree was handed over; a failure is logged and
 * the worktree is removed as usual.
 */
export async function handoverFollowupBestEffort(input: {
  handoverFollowup: HandoverFollowupFn | undefined;
  candidate: HandoverCandidate | undefined;
  signal: AbortSignal;
  fields: Omit<HandoverFollowupInput, 'contextResults' | 'pushed'>;
}): Promise<boolean> {
  const { candidate, signal, fields } = input;
  if (!candidate?.hasFollowup) return false;
  if (process.platform === 'win32') {
    fields.logger.warn('Followup is not supported on Windows; skipping followup and removing worktree');
    return false;
  }
  const { contextResults } = candidate;
  const eligible = contextResults.length > 0
    && contextResults.every((entry) => entry.outcome === 'pushed' || entry.outcome === 'notPushed')
    && !signal.aborted;
  if (!eligible || !input.handoverFollowup) return false;
  try {
    const pushed = contextResults.some((entry) => entry.outcome === 'pushed');
    const handed = await input.handoverFollowup({ ...fields, contextResults, pushed });
    if (!handed.success) {
      fields.logger.error(`followup handover failed, removing the worktree: ${handed.data}`);
      return false;
    }
    if (handed.data.handedOver) fields.logger.info(`worktree ${fields.worktreePath} handed over to its followup`);
    return handed.data.handedOver;
  } catch (error) {
    fields.logger.error(`followup handover failed, removing the worktree: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
