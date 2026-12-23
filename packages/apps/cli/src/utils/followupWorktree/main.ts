import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { type Failure, failure, type Logger, nodeErrnoCode, type Success, success } from '@lumpcode/core';

import type { WorktreeLockReason } from '../../types/LumpExecution';
import { copyEnvFiles, removeEnvFilesNotIgnored } from '../copyEnvFiles';
import { findExecutionWorktree, removeExecutionWorktree, type RemoveExecutionWorktreeOutcome } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { runRefreshCommand } from '../runRefreshCommand';
import { workerFollowupsDirPath } from '../workerPaths';

type ProtectingFollowup = { id: string; workBranch?: string; worktreePath?: string };

/** What the followup records under `followups/` hold: their worktrees and local branches are never cleaned. */
export type ProtectedFollowupWorktrees = {
  executionIds: ReadonlySet<string>;
  /** Normalized (`realpath`, else resolved) workspace paths. */
  worktreePaths: ReadonlySet<string>;
  branches: ReadonlySet<string>;
  followups: readonly ProtectingFollowup[];
};

/** A folder that may be gone: its real path, else its parent's real path joined with its name, else resolved. */
export async function normalizeWorktreePath(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    try {
      return path.join(await fs.realpath(path.dirname(target)), path.basename(target));
    } catch {
      return path.resolve(target);
    }
  }
}

async function readRecord(filePath: string, logger: Logger | undefined): Promise<ProtectingFollowup> {
  const stem = path.basename(filePath, '.json');
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as { id?: unknown; workBranch?: unknown; workspacePath?: unknown };
    return {
      id: typeof parsed.id === 'string' && parsed.id !== '' ? parsed.id : stem,
      ...(typeof parsed.workBranch === 'string' ? { workBranch: parsed.workBranch } : {}),
      ...(typeof parsed.workspacePath === 'string' ? { worktreePath: await normalizeWorktreePath(parsed.workspacePath) } : {}),
    };
  } catch (error) {
    // A record being written or corrupt still protects its id: a read race must never destroy a live worktree.
    logger?.warn(`followup record ${filePath} unreadable, protecting ${stem}: ${error instanceof Error ? error.message : String(error)}`);
    return { id: stem };
  }
}

/**
 * Reads every `followups/<id>.json` record (dotfiles and `.tmp` files ignored). The only reader
 * of `followups/` for cleanup and claim: each record protects its id, its `workBranch` and its
 * `workspacePath`. No `projectName`, or no folder: nothing is protected.
 */
export async function listProtectedFollowupWorktrees(input: {
  globalConfigFolderPath: string;
  projectName: string | undefined;
  logger?: Logger;
}): Promise<ProtectedFollowupWorktrees> {
  const followups: ProtectingFollowup[] = [];
  if (input.projectName !== undefined) {
    const dir = workerFollowupsDirPath({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName });
    let names: string[] = [];
    try {
      names = await fs.readdir(dir);
    } catch (error) {
      if (nodeErrnoCode(error) !== 'ENOENT') input.logger?.warn(`cannot read ${dir}: ${String(error)}`);
    }
    for (const name of names.filter((entry) => !entry.startsWith('.') && entry.endsWith('.json')).sort()) {
      followups.push(await readRecord(path.join(dir, name), input.logger));
    }
  }
  return {
    executionIds: new Set(followups.map((followup) => followup.id)),
    worktreePaths: new Set(followups.flatMap((followup) => (followup.worktreePath ? [followup.worktreePath] : []))),
    branches: new Set(followups.flatMap((followup) => (followup.workBranch ? [followup.workBranch] : []))),
    followups,
  };
}

type ProtectionQuery = {
  protectedSet: ProtectedFollowupWorktrees;
  lumpExecutionId?: string;
  worktreePath?: string;
  branch?: string;
};

/** The id of the followup record matching any supplied key (LumpExecution id, worktree path, branch), if any. */
export async function protectingFollowupId(input: ProtectionQuery): Promise<string | undefined> {
  const { protectedSet, lumpExecutionId, branch } = input;
  const worktreePath = input.worktreePath === undefined ? undefined : await normalizeWorktreePath(input.worktreePath);
  const match = protectedSet.followups.find((followup) =>
    (lumpExecutionId !== undefined && followup.id === lumpExecutionId)
    || (branch !== undefined && followup.workBranch === branch)
    || (worktreePath !== undefined && followup.worktreePath === worktreePath),
  );
  return match?.id;
}

/** Whether a followup record holds this worktree or branch. */
export async function isWorktreeProtectedByFollowup(input: ProtectionQuery): Promise<boolean> {
  return (await protectingFollowupId(input)) !== undefined;
}

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
    });
  });
}

async function relock(worktreePath: string, projectRoot: string, reason: WorktreeLockReason): Promise<Success<string> | Failure<string>> {
  // Not locked: unlock fails, which is fine.
  await runGit(projectRoot, ['worktree', 'unlock', worktreePath]);
  return runGit(projectRoot, ['worktree', 'lock', '--reason', JSON.stringify(reason), worktreePath]);
}

/** Set in the lock reason until `envFiles` and `refreshCommand` succeeded, so a failed or killed preparation is redone. */
function isPreparing(lockReason: string | undefined): boolean {
  try {
    return (JSON.parse(lockReason ?? '') as { preparing?: unknown }).preparing === true;
  } catch {
    return false;
  }
}

async function underGitLock<T>(gitLock: GitCommonDirLockContext, projectRoot: string, fn: () => Promise<Success<T> | Failure<string>>): Promise<Success<T> | Failure<string>> {
  const locked = await withGitCommonDirLock({ lock: { ...gitLock, gitCwd: projectRoot }, fn });
  if (!locked.success) return failure(typeof locked.data === 'string' ? locked.data : locked.data.message);
  return locked.data;
}

export type EnsureFollowupWorktreeResult = { recreated: boolean; missing: boolean };

/**
 * Makes the followup's worktree exist at `worktreePath` on `workBranch`, locked with
 * `{ ...owner, lumpExecutionId }`. Already there on `workBranch`: relocked in place. Missing,
 * detached or on another branch: recreated (or switched) from `origin/<workBranch>` when
 * `pushed`, else `origin/<baseBranch>`, then `envFiles` copied and `refreshCommand` run, as
 * `runExecutor` does. `closing` with that remote branch gone: `missing`, nothing created. A
 * worktree whose preparation failed or was killed is prepared again.
 */
export async function ensureFollowupWorktree(input: {
  projectRoot: string;
  worktreePath: string;
  workBranch: string;
  baseBranch: string;
  pushed: boolean;
  owner: ProcessOwner;
  lumpExecutionId: string;
  envFiles: string[];
  refreshCommand?: string;
  gitLock: GitCommonDirLockContext;
  logger: Logger;
  signal?: AbortSignal;
  closing?: boolean;
}): Promise<Success<EnsureFollowupWorktreeResult> | Failure<string>> {
  const { projectRoot, worktreePath, workBranch, gitLock, logger } = input;
  const reason: WorktreeLockReason = { pid: input.owner.pid, startId: input.owner.startId, lumpExecutionId: input.lumpExecutionId };
  const preparingReason = { ...reason, preparing: true };
  const onBranch = async () => {
    const found = await findExecutionWorktree({ projectRoot, worktreePath });
    return found.success && found.data?.branch === workBranch && !isPreparing(found.data.lockReason);
  };

  if (await onBranch()) {
    const relocked = await underGitLock(gitLock, projectRoot, async () => {
      if (!(await onBranch())) return success(false);
      const locked = await relock(worktreePath, projectRoot, reason);
      return locked.success ? success(true) : locked;
    });
    if (!relocked.success) return relocked;
    if (relocked.data) return success({ recreated: false, missing: false });
  }

  const target = input.pushed ? workBranch : input.baseBranch;
  const trackingRef = `refs/remotes/origin/${target}`;
  const refreshed = await refreshRemoteTrackingRefs({ projectRoot, branches: [target], gitLock, ...(input.signal ? { signal: input.signal } : {}) });
  if (!refreshed.success) return failure(`cannot refresh origin/${target}: ${refreshed.data}`);
  const hasTarget = (await runGit(projectRoot, ['rev-parse', '--verify', '--quiet', `${trackingRef}^{commit}`])).success;
  if (!hasTarget) {
    if (input.closing === true) {
      logger.warn(`followup ${input.lumpExecutionId}: origin/${target} is gone, not recreating ${worktreePath}`);
      return success({ recreated: false, missing: true });
    }
    return failure(`cannot recreate ${worktreePath}: origin/${target} not found`);
  }

  const created = await underGitLock(gitLock, projectRoot, async (): Promise<Success<void> | Failure<string>> => {
    const found = await findExecutionWorktree({ projectRoot, worktreePath });
    if (!found.success) return found;
    if (found.data !== undefined) {
      const switched = found.data.branch === workBranch
        ? success('')
        : await runGit(worktreePath, ['switch', '--no-track', '-C', workBranch, trackingRef]);
      if (!switched.success) return switched;
      const locked = await relock(found.data.path, projectRoot, preparingReason);
      return locked.success ? success(undefined) : locked;
    }
    await fs.rm(worktreePath, { recursive: true, force: true });
    await runGit(projectRoot, ['worktree', 'prune']);
    await fs.mkdir(path.dirname(worktreePath), { recursive: true });
    const added = await runGit(projectRoot, [
      'worktree',
      'add',
      '--lock',
      '--reason',
      JSON.stringify(preparingReason),
      '--no-track',
      '-B',
      workBranch,
      worktreePath,
      trackingRef,
    ]);
    return added.success ? success(undefined) : added;
  });
  if (!created.success) return created;
  logger.info(`followup ${input.lumpExecutionId}: worktree ${worktreePath} recreated from origin/${target}`);

  const copied = await copyEnvFiles({ sourceRoot: projectRoot, targetRoot: worktreePath, patterns: input.envFiles, logger });
  if (!copied.success) return copied;
  const dropped = await removeEnvFilesNotIgnored({ targetRoot: worktreePath, files: copied.data, logger });
  if (!dropped.success) return dropped;
  if (input.refreshCommand) {
    const ran = await runRefreshCommand({
      cwd: worktreePath,
      command: input.refreshCommand,
      projectRoot,
      logger,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!ran.success) return failure(`refreshCommand failed: ${ran.data}`);
  }
  const ready = await underGitLock(gitLock, projectRoot, () => relock(worktreePath, projectRoot, reason));
  if (!ready.success) return ready;
  return success({ recreated: true, missing: false });
}

/** Followup close, before the record is removed: the worktree and its local branch, if still locked by this followup. */
export async function removeFollowupWorktree(input: {
  projectRoot: string;
  worktreePath: string;
  workBranch: string;
  lumpExecutionId: string;
  gitLock: GitCommonDirLockContext;
}): Promise<Success<RemoveExecutionWorktreeOutcome> | Failure<string>> {
  return removeExecutionWorktree({
    projectRoot: input.projectRoot,
    worktreePath: input.worktreePath,
    gitLock: input.gitLock,
    expectedLumpExecutionId: input.lumpExecutionId,
    branch: input.workBranch,
  });
}
