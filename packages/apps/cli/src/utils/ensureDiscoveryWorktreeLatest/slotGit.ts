import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import {
  type BranchName,
  type CommitSha,
  type Failure,
  failure,
  isBranchName,
  isCommitSha,
  isWorkspacePath,
  type Logger,
  type Success,
  success,
  type WorkspacePath,
} from '@lumpcode/core';

import type { BranchMoveFailure } from '../../types/BranchDiscovery';
import { copyEnvFiles } from '../copyEnvFiles';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { runRefreshCommand } from '../runRefreshCommand';

/** In the slot's private git dir: `{ branch, sha }` of the last finished refresh. */
export const REFRESHED_MARKER = 'lumpcode-refreshed';
/** In the slot's private git dir: time of the last read, for the least-recently-used choice. */
export const LAST_READ_MARKER = 'lumpcode-last-read';
const EXCLUDE_LINES = ['/.lumpcode/discovery/', '/.lumpcode/worktrees/'] as const;
/** After a timeout or an abort, how long the move gets to stop (a fetch does not watch the signal). */
const MOVE_STOP_GRACE_MS = 30_000;

export type RefreshedMarker = { branch: BranchName; sha: CommitSha };

export type DiscoveryWorktree = {
  slot: number;
  path: WorkspacePath;
  sha: CommitSha;
  moved: boolean;
  /** Releases the slot lock. Call once, after the read. */
  release: () => Promise<void>;
};

export type DiscoveryWorktreeFailure = Pick<BranchMoveFailure, 'stage' | 'error'>;

export type SlotState = {
  index: number;
  path: WorkspacePath;
  exists: boolean;
  branch?: BranchName;
  lastReadAt: number;
};

export class MoveFailure extends Error {
  constructor(readonly stage: DiscoveryWorktreeFailure['stage'], message: string) {
    super(message);
  }
}

/** Another worktree checked the branch out first (a concurrent move): pick the slot again. */
export class BranchTaken extends Error {
  constructor(readonly holderPath: string) {
    super(`branch already checked out in ${holderPath}`);
  }
}

export function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout, stderr) => {
        resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
      },
    );
  });
}

/** Slot 0 is the main worktree; slot n is `.lumpcode/discovery/<n>/`. */
export function discoverySlotPath(input: { projectRoot: string; index: number }): WorkspacePath {
  if (!Number.isInteger(input.index) || input.index < 0) throw new Error(`invalid discovery worktree slot ${input.index}`);
  const slotPath = input.index === 0 ? input.projectRoot : path.join(input.projectRoot, '.lumpcode', 'discovery', String(input.index));
  if (!isWorkspacePath(slotPath)) throw new Error(`invalid discovery worktree path for slot ${input.index}`);
  return slotPath;
}

export async function privateGitDir(slotPath: string): Promise<string | undefined> {
  const result = await runGit(slotPath, ['rev-parse', '--absolute-git-dir']);
  return result.success ? result.data.trim() : undefined;
}

/** The slot's `lumpcode-refreshed` marker; `undefined` when missing, unreadable or not a worktree. */
export async function readRefreshedMarker(slotPath: string): Promise<RefreshedMarker | undefined> {
  const gitDir = await privateGitDir(slotPath);
  if (!gitDir) return undefined;
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(gitDir, REFRESHED_MARKER), 'utf8')) as Partial<RefreshedMarker>;
    return isBranchName(parsed.branch) && isCommitSha(parsed.sha) ? { branch: parsed.branch, sha: parsed.sha } : undefined;
  } catch {
    return undefined;
  }
}

/** A linked worktree git still knows: its `.git` file resolves (a folder alone would resolve to the main repo). */
async function isWorktree(slotPath: string): Promise<boolean> {
  const stat = await fs.stat(path.join(slotPath, '.git')).catch(() => undefined);
  return stat !== undefined && (await privateGitDir(slotPath)) !== undefined;
}

export async function readSlot(projectRoot: string, index: number): Promise<SlotState> {
  const slotPath = discoverySlotPath({ projectRoot, index });
  const exists = index === 0 || (await isWorktree(slotPath));
  if (!exists) return { index, path: slotPath, exists, lastReadAt: 0 };
  const head = await runGit(slotPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const gitDir = await privateGitDir(slotPath);
  const lastRead = gitDir ? await fs.readFile(path.join(gitDir, LAST_READ_MARKER), 'utf8').catch(() => '') : '';
  const lastReadAt = Date.parse(lastRead.trim());
  const headBranch = head.success ? head.data.trim() : '';
  return {
    index,
    path: slotPath,
    exists,
    ...(isBranchName(headBranch) ? { branch: headBranch } : {}),
    lastReadAt: Number.isNaN(lastReadAt) ? 0 : lastReadAt,
  };
}

/**
 * The order to try slots in: the slot holding the branch alone (git refuses one branch in two
 * worktrees, so another slot cannot take it), else every slot least recently read first. On a
 * tie the main worktree comes last, so a pool with room moves a linked slot first.
 */
export function candidateOrder(slots: SlotState[], branch: string): SlotState[] {
  const holder = slots.find((slot) => slot.branch === branch);
  if (holder) return [holder];
  return [...slots].sort((a, b) => a.lastReadAt - b.lastReadAt || (a.index === 0 ? 1 : b.index === 0 ? -1 : a.index - b.index));
}

async function appendGitInfoExclude(projectRoot: string): Promise<void> {
  const commonDir = await runGit(projectRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!commonDir.success) return;
  const excludePath = path.join(commonDir.data.trim(), 'info', 'exclude');
  const content = await fs.readFile(excludePath, 'utf8').catch(() => '');
  const existing = new Set(content.split(/\r?\n/).map((line) => line.trim()));
  const missing = EXCLUDE_LINES.filter((line) => !existing.has(line));
  if (missing.length === 0) return;
  await fs.mkdir(path.dirname(excludePath), { recursive: true });
  const prefix = content.length === 0 || content.endsWith('\n') ? '' : '\n';
  await fs.appendFile(excludePath, `${prefix}${missing.join('\n')}\n`, 'utf8');
}

export async function realPath(target: string): Promise<string> {
  return fs.realpath(target).catch(() => path.resolve(target));
}

/** The worktree other than `exceptPath` that has `branch` checked out, from `git worktree list --porcelain`. */
async function worktreeHoldingBranch(input: { projectRoot: string; branch: string; exceptPath: string }): Promise<string | undefined> {
  const listed = await runGit(input.projectRoot, ['worktree', 'list', '--porcelain']);
  if (!listed.success) return undefined;
  const except = await realPath(input.exceptPath);
  let current: string | undefined;
  for (const line of listed.data.split('\n')) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${input.branch}` && current !== undefined && (await realPath(current)) !== except) return current;
  }
  return undefined;
}

export async function moveSlot(input: {
  projectRoot: string;
  slot: SlotState;
  branch: string;
  envFiles: string[];
  refreshCommand?: string;
  gitLock: GitCommonDirLockContext;
  logger: Logger;
  signal: AbortSignal;
}): Promise<CommitSha> {
  const { projectRoot, slot, branch, gitLock, logger, signal } = input;
  const refreshed = await refreshRemoteTrackingRefs({ projectRoot, branches: [branch], gitLock });
  if (!refreshed.success) throw new MoveFailure('fetch', refreshed.data);
  const tip = await runGit(projectRoot, ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`]);
  if (!tip.success) throw new MoveFailure('fetch', `origin/${branch} not found`);
  const sha = tip.data.trim();
  if (!isCommitSha(sha)) throw new MoveFailure('fetch', `origin/${branch} returned an invalid sha: ${sha}`);
  if (signal.aborted) throw new MoveFailure('timeout', 'move stopped');

  const moved = await withGitCommonDirLock({
    lock: gitLock,
    fn: async (): Promise<Success<{ takenBy?: string }> | Failure<string>> => {
      // Two processes may pick two free slots for a branch no slot held: the first one to
      // check it out keeps it, the other picks again (git refuses one branch in two worktrees).
      const takenBy = await worktreeHoldingBranch({ projectRoot, branch, exceptPath: slot.path });
      if (takenBy !== undefined) return success({ takenBy });
      if (!slot.exists) {
        await appendGitInfoExclude(projectRoot);
        // A folder left without its worktree (pruned, or a crash in add) is replaced.
        await runGit(projectRoot, ['worktree', 'prune']);
        await fs.rm(slot.path, { recursive: true, force: true });
        await fs.mkdir(path.dirname(slot.path), { recursive: true });
        const added = await runGit(projectRoot, ['worktree', 'add', '-B', branch, slot.path, `refs/remotes/origin/${branch}`]);
        return added.success ? success({}) : added;
      }
      // A move that dies after the reset is redone: the marker no longer matches.
      const gitDir = await privateGitDir(slot.path);
      if (gitDir) await fs.rm(path.join(gitDir, REFRESHED_MARKER), { force: true });
      const hasLocal = await runGit(slot.path, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
      const switched = hasLocal.success
        ? await runGit(slot.path, ['switch', '--discard-changes', branch])
        : await runGit(slot.path, ['switch', '--discard-changes', '-c', branch, '--track', `origin/${branch}`]);
      if (!switched.success) return switched;
      const reset = await runGit(slot.path, ['reset', '-q', '--hard', `refs/remotes/origin/${branch}`]);
      return reset.success ? success({}) : reset;
    },
  });
  if (!moved.success) throw new MoveFailure('reset', typeof moved.data === 'string' ? moved.data : moved.data.message);
  if (!moved.data.success) throw new MoveFailure('reset', moved.data.data);
  if (moved.data.data.takenBy !== undefined) throw new BranchTaken(moved.data.data.takenBy);
  logger.info(`discovery worktree slot ${slot.index} at ${branch} ${sha.slice(0, 12)}`);
  if (signal.aborted) throw new MoveFailure('timeout', 'move stopped');

  // Slot 0 is the source of envFiles; it never receives them.
  if (slot.index !== 0 && input.envFiles.length > 0) {
    const copied = await copyEnvFiles({ sourceRoot: projectRoot, targetRoot: slot.path, patterns: input.envFiles, logger });
    if (!copied.success) throw new MoveFailure('envFiles', copied.data);
  }
  if (input.refreshCommand) {
    const ran = await runRefreshCommand({ cwd: slot.path, command: input.refreshCommand, projectRoot, logger, signal });
    if (!ran.success) throw new MoveFailure(signal.aborted ? 'timeout' : 'refreshCommand', ran.data);
  }
  const gitDir = await privateGitDir(slot.path);
  if (!gitDir) throw new MoveFailure('reset', `${slot.path} is not a worktree`);
  await fs.writeFile(path.join(gitDir, REFRESHED_MARKER), `${JSON.stringify({ branch, sha })}\n`, 'utf8');
  return sha;
}

/**
 * Runs a move with one timeout and the caller's abort. On either, the move is aborted (its
 * `refreshCommand` process group is killed) and given up to `MOVE_STOP_GRACE_MS` to stop before
 * the failure is returned, so the slot lock is not released while the move still writes to the
 * slot (decision 5a).
 */
export async function moveWithTimeout(input: {
  move: (signal: AbortSignal) => Promise<CommitSha>;
  timeoutMs: number;
  label: string;
  signal?: AbortSignal;
}): Promise<CommitSha> {
  const controller = new AbortController();
  let stopReason: string | undefined;
  let onStop: () => void = () => undefined;
  const stopped = new Promise<'stopped'>((resolve) => (onStop = () => resolve('stopped')));
  const stop = (reason: string) => {
    stopReason ??= reason;
    controller.abort();
    onStop();
  };
  const onAbort = () => stop(`${input.label} aborted`);
  input.signal?.addEventListener('abort', onAbort, { once: true });
  if (input.signal?.aborted) onAbort();
  const timer = setTimeout(() => stop(`${input.label} timed out after ${Math.round(input.timeoutMs / 1000)} s`), input.timeoutMs);
  const settled = input.move(controller.signal).then(
    (sha) => ({ sha }),
    (error: unknown) => ({ error }),
  );
  try {
    const first = await Promise.race([settled, stopped]);
    if (first !== 'stopped') {
      if ('error' in first) throw first.error;
      return first.sha;
    }
    const graceTimer = new Promise<'grace'>((resolve) => setTimeout(() => resolve('grace'), MOVE_STOP_GRACE_MS).unref());
    const after = await Promise.race([settled, graceTimer]);
    if (after !== 'grace' && 'error' in after && after.error instanceof BranchTaken) throw after.error;
    throw new MoveFailure('timeout', stopReason ?? `${input.label} stopped`);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
  }
}
