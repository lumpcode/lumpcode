import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import type { WorktreeLockReason } from '../../types/LumpExecution';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';

/** `.lumpcode/worktrees/<branch>/` in the main worktree: the final path of a LumpExecution's worktree. */
export function executionWorktreePath(input: { projectRoot: string; branch: string }): string {
    const segments = input.branch.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        throw new Error(`invalid work branch "${input.branch}"`);
    }
    return path.join(input.projectRoot, '.lumpcode', 'worktrees', ...segments);
}

export type ListedWorktree = {
    path: string;
    head?: string;
    /** Short name of the checked-out branch; absent when detached. */
    branch?: string;
    locked: boolean;
    /** The raw lock reason, C-unquoted. */
    lockReason?: string;
    /** The lock reason when it parses as a `WorktreeLockReason`. */
    owner?: WorktreeLockReason;
};

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
    return new Promise((resolve) => {
        execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
            resolve(error ? failure(`git ${args[0]} ${args[1] ?? ''} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
        });
    });
}

/** Undoes git's C-style quoting (`"..."` with `\"`, `\\`, `\n`, `\t` and octal escapes). */
export function cUnquote(value: string): string {
    if (!(value.length >= 2 && value.startsWith('"') && value.endsWith('"'))) return value;
    const body = value.slice(1, -1);
    const bytes: number[] = [];
    const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
    for (let i = 0; i < body.length; i++) {
        const char = body[i]!;
        if (char !== '\\') {
            bytes.push(...Buffer.from(char, 'utf8'));
            continue;
        }
        const next = body[i + 1] ?? '';
        if (/[0-7]/.test(next)) {
            bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
            i += 3;
        } else {
            bytes.push(simple[next] ?? next.charCodeAt(0));
            i += 1;
        }
    }
    return Buffer.from(bytes).toString('utf8');
}

function parseLockReason(reason: string | undefined): WorktreeLockReason | undefined {
    if (!reason) return undefined;
    try {
        const parsed = JSON.parse(reason) as Partial<WorktreeLockReason>;
        if (
            Number.isInteger(parsed.pid) &&
            typeof parsed.startId === 'string' &&
            typeof parsed.lumpExecutionId === 'string'
        ) {
            return { pid: parsed.pid!, startId: parsed.startId, lumpExecutionId: parsed.lumpExecutionId };
        }
    } catch {
        // Not ours: a lock taken by hand or by another tool.
    }
    return undefined;
}

/** Every worktree of the repo (`git worktree list --porcelain`), lock reasons unquoted and parsed. */
export async function listExecutionWorktrees(input: { projectRoot: string }): Promise<Success<ListedWorktree[]> | Failure<string>> {
    const listed = await runGit(input.projectRoot, ['worktree', 'list', '--porcelain']);
    if (!listed.success) return listed;
    const worktrees: ListedWorktree[] = [];
    let current: ListedWorktree | undefined;
    for (const line of listed.data.split('\n')) {
        if (line.startsWith('worktree ')) {
            current = { path: line.slice('worktree '.length), locked: false };
            worktrees.push(current);
        } else if (!current) {
            continue;
        } else if (line.startsWith('HEAD ')) {
            current.head = line.slice('HEAD '.length);
        } else if (line.startsWith('branch ')) {
            current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
        } else if (line === 'locked' || line.startsWith('locked ')) {
            current.locked = true;
            const reason = line === 'locked' ? undefined : cUnquote(line.slice('locked '.length));
            if (reason !== undefined) current.lockReason = reason;
            const owner = parseLockReason(reason);
            if (owner) current.owner = owner;
        }
    }
    return success(worktrees);
}

async function realPathOrSelf(target: string): Promise<string> {
    // The folder may be gone: resolve its parent (tmp folders are symlinks on macOS).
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

/** The listed worktree at `worktreePath`, if any. */
export async function findExecutionWorktree(input: {
    projectRoot: string;
    worktreePath: string;
}): Promise<Success<ListedWorktree | undefined> | Failure<string>> {
    const listed = await listExecutionWorktrees(input);
    if (!listed.success) return listed;
    const wanted = await realPathOrSelf(input.worktreePath);
    for (const worktree of listed.data) {
        if ((await realPathOrSelf(worktree.path)) === wanted) return success(worktree);
    }
    return success(undefined);
}

function lockFailure(data: string | { message: string }): Failure<string> {
    return failure(typeof data === 'string' ? data : data.message);
}

/**
 * Under the git lock, one call: `git worktree add --detach --lock --reason <json> <path> <sha>`,
 * so the worktree is never unlocked. Fails when the path is taken.
 */
export async function addLockedExecutionWorktree(input: {
    projectRoot: string;
    worktreePath: string;
    sha: string;
    reason: WorktreeLockReason;
    gitLock: GitCommonDirLockContext;
}): Promise<Success<void> | Failure<string>> {
    const { projectRoot, worktreePath, sha, reason } = input;
    const locked = await withGitCommonDirLock({
        lock: { ...input.gitLock, gitCwd: projectRoot },
        fn: async () => {
            await fs.mkdir(path.dirname(worktreePath), { recursive: true });
            return runGit(projectRoot, [
                'worktree', 'add', '--detach', '--lock', '--reason', JSON.stringify(reason), worktreePath, sha,
            ]);
        },
    });
    if (!locked.success) return lockFailure(locked.data);
    return locked.data.success ? success(undefined) : locked.data;
}

export type RemoveExecutionWorktreeOutcome = 'removed' | 'absent' | 'otherOwner';

/**
 * Under the git lock, in one section: reads the worktree at `worktreePath`; when
 * `expectedLumpExecutionId` is set and its lock reason names another LumpExecution, keeps it
 * (`otherOwner`). Else `git worktree remove -f -f` (the second `-f` overrides the lock), then
 * `git branch -D` of its `lump/…` branch. A folder git no longer lists is deleted (`absent`).
 */
export async function removeExecutionWorktree(input: {
    projectRoot: string;
    worktreePath: string;
    gitLock: GitCommonDirLockContext;
    expectedLumpExecutionId?: string;
    /**
     * Remove only an unlocked worktree (or a folder git does not list): a worktree locked by the
     * time the git lock is held belongs to someone and gives `otherOwner`.
     */
    onlyIfUnowned?: boolean;
    /** Also deleted when no worktree has it checked out (a branch left by a failed switch). */
    branch?: string;
}): Promise<Success<RemoveExecutionWorktreeOutcome> | Failure<string>> {
    const { projectRoot, worktreePath, expectedLumpExecutionId } = input;
    const locked = await withGitCommonDirLock({
        lock: { ...input.gitLock, gitCwd: projectRoot },
        fn: async (): Promise<Success<RemoveExecutionWorktreeOutcome> | Failure<string>> => {
            const found = await findExecutionWorktree({ projectRoot, worktreePath });
            if (!found.success) return found;
            const worktree = found.data;
            if (worktree === undefined) {
                await fs.rm(worktreePath, { recursive: true, force: true });
                await runGit(projectRoot, ['worktree', 'prune']);
                if (input.branch?.startsWith(LUMP_BRANCH_PREFIX)) await deleteBranchIfFree(projectRoot, input.branch);
                return success<RemoveExecutionWorktreeOutcome>('absent');
            }
            if (input.onlyIfUnowned && worktree.locked) {
                return success<RemoveExecutionWorktreeOutcome>('otherOwner');
            }
            if (expectedLumpExecutionId !== undefined && worktree.owner?.lumpExecutionId !== expectedLumpExecutionId) {
                return success<RemoveExecutionWorktreeOutcome>('otherOwner');
            }
            const removed = await runGit(projectRoot, ['worktree', 'remove', '-f', '-f', worktree.path]);
            if (!removed.success) return removed;
            for (const branch of new Set([worktree.branch, input.branch])) {
                if (branch?.startsWith(LUMP_BRANCH_PREFIX)) await deleteBranchIfFree(projectRoot, branch);
            }
            return success<RemoveExecutionWorktreeOutcome>('removed');
        },
    });
    if (!locked.success) return lockFailure(locked.data);
    return locked.data;
}

async function deleteBranchIfFree(projectRoot: string, branch: string): Promise<void> {
    const listed = await listExecutionWorktrees({ projectRoot });
    if (listed.success && listed.data.some((worktree) => worktree.branch === branch)) return;
    await runGit(projectRoot, ['branch', '-D', branch]);
}
