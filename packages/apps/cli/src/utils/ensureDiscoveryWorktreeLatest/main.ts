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

type EnsureDiscoveryWorktreeInput = {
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
};

type SlotContext = EnsureDiscoveryWorktreeInput & {
  poolSize: number;
  slotWaitTimeoutMs: number;
  waitStartedAt: number;
  gitLock: GitCommonDirLockContext;
};

type HeldSlot = { slot: SlotState; release: () => Promise<void> };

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
export async function ensureDiscoveryWorktreeLatest(
  input: EnsureDiscoveryWorktreeInput,
): Promise<Success<DiscoveryWorktree> | Failure<DiscoveryWorktreeFailure>> {
  const { globalConfigFolderPath, projectRoot, projectName, logger } = input;
  const ctx: SlotContext = {
    ...input,
    poolSize: Math.max(1, Math.floor(input.maxDiscoveryWorktrees)),
    slotWaitTimeoutMs: input.slotWaitTimeoutMs ?? DEFAULT_SLOT_WAIT_MS,
    waitStartedAt: Date.now(),
    gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: DISCOVERY_SCAN_LOCK_HOLDER, lockMode: 'wait', projectName, logger },
  };
  for (;;) {
    const held = await waitForSlot(ctx);
    if (!held.success) return held;
    const { slot, release } = held.data;
    try {
      const { sha, moved } = await refreshSlot(ctx, slot);
      return success({ slot: slot.index, path: slot.path, sha, moved, release });
    } catch (error) {
      await release();
      const failed = await moveErrorToFailure(ctx, slot, error);
      if (failed) return failed;
    }
  }
}

function readPool(ctx: SlotContext): Promise<SlotState[]> {
  return Promise.all(Array.from({ length: ctx.poolSize }, (_, index) => readSlot(ctx.projectRoot, index)));
}

/** Polls until a slot lock is held, the wait times out (measured from the first call), or the signal aborts. */
async function waitForSlot(ctx: SlotContext): Promise<Success<HeldSlot> | Failure<DiscoveryWorktreeFailure>> {
  const { branch, logger, slotWaitTimeoutMs } = ctx;
  let loggedWait = false;
  for (;;) {
    if (ctx.signal?.aborted) return failure({ stage: 'timeout' as const, error: `move of a slot to ${branch} aborted` });
    const held = await tryLockSlot(ctx);
    if (held) return success(held);
    if (Date.now() - ctx.waitStartedAt >= slotWaitTimeoutMs) {
      return failure({ stage: 'timeout' as const, error: `no discovery worktree slot free for ${branch} after ${Math.round(slotWaitTimeoutMs / 1000)} s` });
    }
    if (!loggedWait) {
      logger.info(`waiting for a discovery worktree slot for ${branch}`);
      loggedWait = true;
    }
    await new Promise((resolve) => setTimeout(resolve, SLOT_POLL_MS));
  }
}

/** One pass over the candidate slots; `undefined` when every lock is taken or another slot took the branch meanwhile. */
async function tryLockSlot(ctx: SlotContext): Promise<HeldSlot | undefined> {
  const { globalConfigFolderPath, projectName, branch } = ctx;
  for (const candidate of candidateOrder(await readPool(ctx), branch)) {
    const lock = await acquireDiscoveryWorktreeSlotLock({ globalConfigFolderPath, projectName, index: candidate.index, mode: 'fail' });
    if (!lock.success) continue;
    // Re-read under the lock: another holder may have moved a slot to the branch meanwhile.
    const fresh = await readPool(ctx);
    const holder = fresh.find((slot) => slot.branch === branch);
    if (holder && holder.index !== candidate.index) {
      await lock.data();
      return undefined;
    }
    return { slot: fresh[candidate.index]!, release: lock.data };
  }
  return undefined;
}

async function resolveRemoteSha(ctx: SlotContext): Promise<CommitSha> {
  const ref = `refs/heads/${ctx.branch}`;
  const remote = await runGitCommand({ cwd: ctx.projectRoot, args: ['ls-remote', '--heads', 'origin', ref] });
  if (!remote.success) throw new MoveFailure('fetch', remote.data);
  const target = remote.data.split('\n').map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === ref)?.[0];
  if (!isCommitSha(target)) throw new MoveFailure('fetch', `branch ${ctx.branch} not found on origin`);
  return target;
}

/** Moves the locked slot to the branch's remote sha unless its marker already names it, then stamps its last read. */
async function refreshSlot(ctx: SlotContext, slot: SlotState): Promise<{ sha: CommitSha; moved: boolean }> {
  const { projectRoot, branch, logger, gitLock, signal, envFiles = [], refreshCommand, moveTimeoutMs = REFRESH_COMMAND_TIMEOUT_MS } = ctx;
  const target = await resolveRemoteSha(ctx);
  const marker = slot.exists ? await readRefreshedMarker(slot.path) : undefined;
  const upToDate = marker?.branch === branch && marker.sha === target && slot.branch === branch;
  const sha = upToDate
    ? target
    : await moveWithTimeout({
        move: (moveSignal) => moveSlot({
          projectRoot,
          slot,
          branch,
          envFiles,
          ...(refreshCommand ? { refreshCommand } : {}),
          gitLock,
          logger,
          signal: moveSignal,
        }),
        timeoutMs: moveTimeoutMs,
        label: `move of slot ${slot.index} to ${branch}`,
        ...(signal ? { signal } : {}),
      });
  const gitDir = await privateGitDir(slot.path);
  if (gitDir) await fs.writeFile(path.join(gitDir, LAST_READ_MARKER), `${new Date().toISOString()}\n`, 'utf8');
  return { sha, moved: !upToDate };
}

/** Maps a failed move to the caller's failure, or `undefined` when another pool slot took the branch and picking again can succeed. */
async function moveErrorToFailure(ctx: SlotContext, slot: SlotState, error: unknown): Promise<Failure<DiscoveryWorktreeFailure> | undefined> {
  const { projectRoot, branch, logger } = ctx;
  if (error instanceof BranchTaken) {
    const slotPaths = await Promise.all(Array.from({ length: ctx.poolSize }, (_, index) => realPath(discoverySlotPath({ projectRoot, index }))));
    if (slotPaths.includes(await realPath(error.holderPath))) {
      logger.verbose(`discovery worktree slot ${slot.index}: ${branch} was taken by ${error.holderPath}; picking the slot again`);
      return undefined;
    }
    // A worktree outside the pool holds it: no slot can ever take the branch.
    logger.warn(`discovery worktree slot ${slot.index}: ${branch} is checked out in ${error.holderPath}, outside the discovery pool`);
    return failure({ stage: 'reset' as const, error: `${branch} is checked out in ${error.holderPath}, outside the discovery pool` });
  }
  if (error instanceof MoveFailure) {
    logger.warn(`discovery worktree slot ${slot.index}: ${error.stage} failed for ${branch}: ${error.message}`);
    return failure({ stage: error.stage, error: error.message });
  }
  return failure({ stage: 'reset' as const, error: error instanceof Error ? error.message : String(error) });
}
