import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { type CommitSha, type Failure, failure, isCommitSha, type Logger, type Success, success } from '@lumpcode/core';

import { DISCOVERY_SCAN_LOCK_HOLDER, REFRESH_COMMAND_TIMEOUT_MS } from '../../consts';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { runGitCommand } from '../runGitCommand';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';
import {
  BranchTaken,
  candidateOrder,
  discoverySlotPath,
  type DiscoveryWorktree,
  type DiscoveryWorktreeFailure,
  LAST_READ_MARKER,
  MoveFailure,
  moveSlot,
  moveWithTimeout,
  privateGitDir,
  readRefreshedMarker,
  readSlot,
  realPath,
  type RefreshedMarker,
  type SlotState,
} from './slotGit';

export {
  discoverySlotPath,
  type DiscoveryWorktree,
  type DiscoveryWorktreeFailure,
  readRefreshedMarker,
  type RefreshedMarker,
};

const SLOT_POLL_MS = 250;
/** Default wait for a free slot: a move takes at most 15 minutes, so a `run` waits for one. */
const DEFAULT_SLOT_WAIT_MS = REFRESH_COMMAND_TIMEOUT_MS + 60_000;

/**
 * Gives a discovery worktree slot at `branch`'s latest sha, refreshed, with its lock held.
 * Picks the slot holding the branch, else the least recently read free
 * slot (slot 0 is the main worktree, slots 1+ live at `.lumpcode/discovery/<n>/`, at most
 * `maxDiscoveryWorktrees`), else waits up to `slotWaitTimeoutMs`. Under the slot lock it resolves
 * the target with `ls-remote`; when the `lumpcode-refreshed` marker already names it, nothing
 * moves. Otherwise it refreshes the branch's tracking ref, creates the slot (`worktree add -B`)
 * or switches and hard-resets it under the git lock, copies `envFiles` (never into slot 0), runs
 * `refreshCommand` with the git lock released, then writes the marker. One timeout covers the
 * whole move. The caller reads, then calls `release`.
 */
export async function ensureDiscoveryWorktreeLatest(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  branch: string;
  maxDiscoveryWorktrees: number;
  envFiles?: string[];
  refreshCommand?: string;
  logger: Logger;
  slotWaitTimeoutMs?: number;
  moveTimeoutMs?: number;
  /** Aborts the wait or the move (its `refreshCommand` is killed); the lock is released after the move stops. */
  signal?: AbortSignal;
}): Promise<Success<DiscoveryWorktree> | Failure<DiscoveryWorktreeFailure>> {
  const { projectRoot, globalConfigFolderPath, projectName, branch, logger } = input;
  const poolSize = Math.max(1, Math.floor(input.maxDiscoveryWorktrees));
  const slotWaitTimeoutMs = input.slotWaitTimeoutMs ?? DEFAULT_SLOT_WAIT_MS;
  const gitLock: GitCommonDirLockContext = {
    globalConfigFolderPath,
    gitCwd: projectRoot,
    lumpName: DISCOVERY_SCAN_LOCK_HOLDER,
    lockMode: 'wait',
    projectName,
    logger,
  };

  const waitStartedAt = Date.now();
  let loggedWait = false;
  for (;;) {
    let held: { slot: SlotState; release: () => Promise<void> } | undefined;
    while (!held) {
      if (input.signal?.aborted) return failure({ stage: 'timeout' as const, error: `move of a slot to ${branch} aborted` });
      const slots = await Promise.all(Array.from({ length: poolSize }, (_, index) => readSlot(projectRoot, index)));
      for (const candidate of candidateOrder(slots, branch)) {
        const lock = await acquireDiscoveryWorktreeSlotLock({ globalConfigFolderPath, projectName, index: candidate.index, mode: 'fail' });
        if (!lock.success) continue;
        // Re-read under the lock: another holder may have moved a slot to the branch meanwhile.
        const fresh = await Promise.all(Array.from({ length: poolSize }, (_, index) => readSlot(projectRoot, index)));
        const holder = fresh.find((slot) => slot.branch === branch);
        if (holder && holder.index !== candidate.index) {
          await lock.data();
          break;
        }
        held = { slot: fresh[candidate.index]!, release: lock.data };
        break;
      }
      if (held) break;
      if (Date.now() - waitStartedAt >= slotWaitTimeoutMs) {
        return failure({ stage: 'timeout' as const, error: `no discovery worktree slot free for ${branch} after ${Math.round(slotWaitTimeoutMs / 1000)} s` });
      }
      if (!loggedWait) {
        logger.info(`waiting for a discovery worktree slot for ${branch}`);
        loggedWait = true;
      }
      await new Promise((resolve) => setTimeout(resolve, SLOT_POLL_MS));
    }

    const { slot, release } = held;
    try {
      const remote = await runGitCommand({ cwd: projectRoot, args: ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`] });
      if (!remote.success) throw new MoveFailure('fetch', remote.data);
      const target = remote.data.split('\n').map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === `refs/heads/${branch}`)?.[0];
      if (!isCommitSha(target)) throw new MoveFailure('fetch', `branch ${branch} not found on origin`);

      const marker = slot.exists ? await readRefreshedMarker(slot.path) : undefined;
      let sha: CommitSha = target;
      let moved = false;
      if (!(marker?.branch === branch && marker.sha === target && slot.branch === branch)) {
        sha = await moveWithTimeout({
          move: (signal) => moveSlot({
            projectRoot,
            slot,
            branch,
            envFiles: input.envFiles ?? [],
            ...(input.refreshCommand ? { refreshCommand: input.refreshCommand } : {}),
            gitLock,
            logger,
            signal,
          }),
          timeoutMs: input.moveTimeoutMs ?? REFRESH_COMMAND_TIMEOUT_MS,
          label: `move of slot ${slot.index} to ${branch}`,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        moved = true;
      }
      const gitDir = await privateGitDir(slot.path);
      if (gitDir) await fs.writeFile(path.join(gitDir, LAST_READ_MARKER), `${new Date().toISOString()}\n`, 'utf8');
      return success({ slot: slot.index, path: slot.path, sha, moved, release });
    } catch (error) {
      await release();
      if (error instanceof BranchTaken) {
        const slotPaths = await Promise.all(Array.from({ length: poolSize }, (_, index) => realPath(discoverySlotPath({ projectRoot, index }))));
        if (!slotPaths.includes(await realPath(error.holderPath))) {
          // A worktree outside the pool holds it: no slot can ever take the branch.
          logger.warn(`discovery worktree slot ${slot.index}: ${branch} is checked out in ${error.holderPath}, outside the discovery pool`);
          return failure({ stage: 'reset' as const, error: `${branch} is checked out in ${error.holderPath}, outside the discovery pool` });
        }
        logger.verbose(`discovery worktree slot ${slot.index}: ${branch} was taken by ${error.holderPath}; picking the slot again`);
        continue;
      }
      if (error instanceof MoveFailure) {
        logger.warn(`discovery worktree slot ${slot.index}: ${error.stage} failed for ${branch}: ${error.message}`);
        return failure({ stage: error.stage, error: error.message });
      }
      return failure({ stage: 'reset' as const, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
