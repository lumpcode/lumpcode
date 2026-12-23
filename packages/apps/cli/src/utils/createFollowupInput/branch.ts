import type { Logger } from '@lumpcode/core';

import { localTrackingSha } from '../followupHost/supervise';
import type { FollowupCloseReason, FollowupRecord } from '../followupRegistry';
import { getContextStatuses } from '../getContextStatus';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { gitStdout } from './git';

/** How long one remote answer of `branch.isClosed()` is reused. */
export const FOLLOWUP_IS_CLOSED_TTL_MS = 10_000;

const REFS_HEADS = 'refs/heads/';

type BranchCheckInput = {
  record: FollowupRecord;
  projectRoot: string;
  gitLock: GitCommonDirLockContext;
  logger: Logger;
  /** Local flag + on-disk `closeRequest`, no network. */
  isClosedLocal: () => Promise<boolean>;
  /** Persists the reason and schedules the close. */
  requestClose: (reason: FollowupCloseReason) => Promise<void>;
};

async function remoteHeads(projectRoot: string, branches: string[]): Promise<Map<string, string>> {
  const stdout = await gitStdout(projectRoot, ['ls-remote', '--heads', 'origin', ...branches.map((branch) => `${REFS_HEADS}${branch}`)]);
  const heads = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (sha && ref?.startsWith(REFS_HEADS)) heads.set(ref.slice(REFS_HEADS.length), sha);
  }
  return heads;
}

/** `merged` when every pushed context is finished on `origin/<base>`, `branchDeleted` when the work branch left origin. */
async function detectClosure(input: BranchCheckInput): Promise<FollowupCloseReason | undefined> {
  const { record, projectRoot } = input;
  const heads = await remoteHeads(projectRoot, [record.baseBranch, record.workBranch]);
  const baseSha = heads.get(record.baseBranch);
  if (baseSha !== undefined && baseSha !== (await localTrackingSha(projectRoot, record.baseBranch))) {
    const refreshed = await refreshRemoteTrackingRefs({ projectRoot, branches: [record.baseBranch], gitLock: input.gitLock });
    if (!refreshed.success) throw new Error(refreshed.data);
  }
  const pushed = record.contexts.filter((entry) => entry.pushed).map((entry) => entry.context.name);
  if (pushed.length > 0) {
    const statuses = await getContextStatuses({ projectRoot, lumpName: record.lumpName, baseBranch: record.baseBranch, contextNames: pushed, skipRefresh: true });
    if (pushed.every((name) => statuses.get(name) === 'finished')) return 'merged';
  }
  return heads.has(record.workBranch) ? undefined : 'branchDeleted';
}

/**
 * `branch.isClosed()`: local first, then one `ls-remote` shared by concurrent callers and reused
 * for 10 s. `fresh()` skips the reuse (the check `git.push` runs right before pushing).
 */
export function createBranchCheck(input: BranchCheckInput) {
  let cached: { at: number; closed: boolean } | undefined;
  let inFlight: Promise<boolean> | undefined;

  async function check(): Promise<boolean> {
    try {
      const reason = await detectClosure(input);
      cached = { at: Date.now(), closed: reason !== undefined };
      if (reason) await input.requestClose(reason);
      return reason !== undefined;
    } catch (error) {
      input.logger.warn(`followup ${input.record.id}: closure check failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  function fresh(): Promise<boolean> {
    if (!inFlight) {
      const started = check().finally(() => (inFlight = undefined));
      inFlight = started;
    }
    return inFlight;
  }

  return {
    fresh,
    async isClosed(): Promise<boolean> {
      if (await input.isClosedLocal()) return true;
      if (cached && Date.now() - cached.at < FOLLOWUP_IS_CLOSED_TTL_MS) return cached.closed;
      return fresh();
    },
  };
}
