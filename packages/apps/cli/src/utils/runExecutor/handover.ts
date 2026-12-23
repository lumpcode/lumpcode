import type { ContextResult, Failure, JsonValue, Logger, LumpVariables, Success } from '@lumpcode/core';

import type { LumpExecution } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { handoverToFollowup } from '../followupHost/handover';
import { listLiveWorkerProcessLockHolders } from '../workerLocks';

export type HandoverFollowupInput = {
  lumpExecution: LumpExecution;
  resolved: ResolvedProjectLocalConfig;
  branch: string;
  worktreePath: string;
  contextResults: ContextResult[];
  /** At least one context pushed: the followup continues from `origin/<branch>`, else from the base branch. */
  pushed: boolean;
  executedSha: string;
  /** The lump config's `lumpVariables`, kept in the followup record. */
  lumpVariables?: LumpVariables;
  /** JSON value returned by `finish`, kept in the followup record. */
  finishResult?: JsonValue;
  logger: Logger;
  globalConfigFolderPath: string;
  projectRoot: string;
};

/** Hands the run's worktree over to a followup host. `handedOver: true`: the executor keeps the worktree. */
export type HandoverFollowupFn = (input: HandoverFollowupInput) => Promise<Success<{ handedOver: boolean }> | Failure<string>>;

/** What `execute` learned once `runLump` succeeded: whether the lump has a `followup` and how each context ended. */
export type HandoverCandidate = {
  hasFollowup: boolean;
  contextResults: ContextResult[];
  lumpVariables?: LumpVariables;
  finishResult?: JsonValue;
};

/** An independent `run` handed over with no live supervisor: nothing relaunches or auto-closes its followup. */
async function warnWithoutSupervisor(fields: Omit<HandoverFollowupInput, 'contextResults' | 'pushed'>): Promise<void> {
  const id = fields.lumpExecution.id;
  const supervisors = await listLiveWorkerProcessLockHolders({ globalConfigFolderPath: fields.globalConfigFolderPath, projectName: fields.resolved.projectName, process: 'supervisor' });
  if (supervisors.length > 0) return;
  fields.logger.warn(
    `followup ${id} runs, but no worker runs: it is not relaunched after a crash nor closed when its branch merges `
    + `until \`lumpcode start\`; close it with \`lumpcode followup-close ${id}\``,
  );
}

/**
 * Calls `handoverFollowup` (default `handoverToFollowup`) when the run is eligible: the lump has a function `followup`, at least
 * one context ran and every one ended `pushed` or `notPushed`, the run was not cancelled, and not
 * on Windows (warned there). Returns whether the worktree was handed over; a failure is logged and
 * the worktree is removed as usual. An independent run (no `dueItemId`) handed over with no live
 * supervisor warns that its followup is neither relaunched nor auto-closed.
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
  if (!eligible) return false;
  const handoverFollowup = input.handoverFollowup ?? handoverToFollowup;
  try {
    const pushed = contextResults.some((entry) => entry.outcome === 'pushed');
    const lumpVariables = candidate.lumpVariables;
    const finishResult = candidate.finishResult;
    const handed = await handoverFollowup({
      ...fields,
      contextResults,
      pushed,
      ...(lumpVariables ? { lumpVariables } : {}),
      ...(finishResult !== undefined ? { finishResult } : {}),
    });
    if (!handed.success) {
      fields.logger.error(`followup handover failed, removing the worktree: ${handed.data}`);
      return false;
    }
    if (!handed.data.handedOver) return false;
    fields.logger.info(`worktree ${fields.worktreePath} handed over to its followup`);
    if (fields.lumpExecution.dueItemId === undefined) await warnWithoutSupervisor(fields);
    return true;
  } catch (error) {
    fields.logger.error(`followup handover failed, removing the worktree: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
