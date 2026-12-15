import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import { DISCOVERY_SCAN_LOCK_HOLDER, REFRESH_COMMAND_TIMEOUT_MS } from '../../consts';
import type { BranchMoveFailure } from '../../types/BranchDiscovery';
import { copyEnvFiles } from '../copyEnvFiles';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { runRefreshCommand } from '../runRefreshCommand';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';

/** In the slot's private git dir: `{ branch, sha }` of the last finished refresh. */
const REFRESHED_MARKER = 'lumpcode-refreshed';
/** In the slot's private git dir: time of the last read, for the least-recently-used choice. */
const LAST_READ_MARKER = 'lumpcode-last-read';
const EXCLUDE_LINES = ['/.lumpcode/discovery/', '/.lumpcode/worktrees/'] as const;
const SLOT_POLL_MS = 250;
/** Default wait for a free slot: a move takes at most 15 minutes, so a `run` waits for one. */
const DEFAULT_SLOT_WAIT_MS = REFRESH_COMMAND_TIMEOUT_MS + 60_000;

export type RefreshedMarker = { branch: string; sha: string };

export type DiscoveryWorktree = {
    slot: number;
    path: string;
    sha: string;
    moved: boolean;
    /** Releases the slot lock. Call once, after the read. */
    release: () => Promise<void>;
};

export type DiscoveryWorktreeFailure = Pick<BranchMoveFailure, 'stage' | 'error'>;

type SlotState = {
    index: number;
    path: string;
    exists: boolean;
    branch?: string;
    lastReadAt: number;
};

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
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
export function discoverySlotPath(input: { projectRoot: string; index: number }): string {
    if (!Number.isInteger(input.index) || input.index < 0) throw new Error(`invalid discovery worktree slot ${input.index}`);
    return input.index === 0 ? input.projectRoot : path.join(input.projectRoot, '.lumpcode', 'discovery', String(input.index));
}

async function privateGitDir(slotPath: string): Promise<string | undefined> {
    const result = await runGit(slotPath, ['rev-parse', '--absolute-git-dir']);
    return result.success ? result.data.trim() : undefined;
}

/** The slot's `lumpcode-refreshed` marker; `undefined` when missing, unreadable or not a worktree. */
export async function readRefreshedMarker(slotPath: string): Promise<RefreshedMarker | undefined> {
    const gitDir = await privateGitDir(slotPath);
    if (!gitDir) return undefined;
    try {
        const parsed = JSON.parse(await fs.readFile(path.join(gitDir, REFRESHED_MARKER), 'utf8')) as Partial<RefreshedMarker>;
        return typeof parsed.branch === 'string' && typeof parsed.sha === 'string' ? { branch: parsed.branch, sha: parsed.sha } : undefined;
    } catch {
        return undefined;
    }
}

/** A linked worktree git still knows: its `.git` file resolves (a folder alone would resolve to the main repo). */
async function isWorktree(slotPath: string): Promise<boolean> {
    const stat = await fs.stat(path.join(slotPath, '.git')).catch(() => undefined);
    return stat !== undefined && (await privateGitDir(slotPath)) !== undefined;
}

async function readSlot(projectRoot: string, index: number): Promise<SlotState> {
    const slotPath = discoverySlotPath({ projectRoot, index });
    const exists = index === 0 || (await isWorktree(slotPath));
    if (!exists) return { index, path: slotPath, exists, lastReadAt: 0 };
    const head = await runGit(slotPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const gitDir = await privateGitDir(slotPath);
    const lastRead = gitDir ? await fs.readFile(path.join(gitDir, LAST_READ_MARKER), 'utf8').catch(() => '') : '';
    const lastReadAt = Date.parse(lastRead.trim());
    return {
        index,
        path: slotPath,
        exists,
        ...(head.success && head.data.trim() ? { branch: head.data.trim() } : {}),
        lastReadAt: Number.isNaN(lastReadAt) ? 0 : lastReadAt,
    };
}

/**
 * The order to try slots in: the slot holding the branch alone (git refuses one branch in two
 * worktrees, so another slot cannot take it), else every slot least recently read first. On a
 * tie the main worktree comes last, so a pool with room moves a linked slot first.
 */
function candidateOrder(slots: SlotState[], branch: string): SlotState[] {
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

class MoveFailure extends Error {
    constructor(readonly stage: DiscoveryWorktreeFailure['stage'], message: string) {
        super(message);
    }
}

async function moveSlot(input: {
    projectRoot: string;
    slot: SlotState;
    branch: string;
    envFiles: string[];
    refreshCommand?: string;
    gitLock: GitCommonDirLockContext;
    logger: Logger;
    signal: AbortSignal;
}): Promise<string> {
    const { projectRoot, slot, branch, gitLock, logger, signal } = input;
    const refreshed = await refreshRemoteTrackingRefs({ projectRoot, branches: [branch], gitLock });
    if (!refreshed.success) throw new MoveFailure('fetch', refreshed.data);
    const tip = await runGit(projectRoot, ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`]);
    if (!tip.success) throw new MoveFailure('fetch', `origin/${branch} not found`);
    const sha = tip.data.trim();
    if (signal.aborted) throw new MoveFailure('timeout', 'move timed out');

    const moved = await withGitCommonDirLock({
        lock: gitLock,
        fn: async (): Promise<Success<void> | Failure<string>> => {
            if (!slot.exists) {
                await appendGitInfoExclude(projectRoot);
                // A folder left without its worktree (pruned, or a crash in add) is replaced.
                await runGit(projectRoot, ['worktree', 'prune']);
                await fs.rm(slot.path, { recursive: true, force: true });
                await fs.mkdir(path.dirname(slot.path), { recursive: true });
                const added = await runGit(projectRoot, ['worktree', 'add', '-B', branch, slot.path, `refs/remotes/origin/${branch}`]);
                return added.success ? success(undefined) : added;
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
            return reset.success ? success(undefined) : reset;
        },
    });
    if (!moved.success) throw new MoveFailure('reset', typeof moved.data === 'string' ? moved.data : moved.data.message);
    if (!moved.data.success) throw new MoveFailure('reset', moved.data.data);
    logger.info(`discovery worktree slot ${slot.index} at ${branch} ${sha.slice(0, 12)}`);
    if (signal.aborted) throw new MoveFailure('timeout', 'move timed out');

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
 * Gives a discovery worktree slot at `branch`'s latest sha, refreshed, with its lock held
 * (decisions 5, 5a). Picks the slot holding the branch, else the least recently read free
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
    let held: { slot: SlotState; release: () => Promise<void> } | undefined;
    while (!held) {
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
        const remote = await runGit(projectRoot, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
        if (!remote.success) throw new MoveFailure('fetch', remote.data);
        const target = remote.data.split('\n').map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === `refs/heads/${branch}`)?.[0];
        if (!target) throw new MoveFailure('fetch', `branch ${branch} not found on origin`);

        const marker = slot.exists ? await readRefreshedMarker(slot.path) : undefined;
        let sha = target;
        let moved = false;
        if (!(marker?.branch === branch && marker.sha === target && slot.branch === branch)) {
            const controller = new AbortController();
            let timer: NodeJS.Timeout | undefined;
            const moveTimeoutMs = input.moveTimeoutMs ?? REFRESH_COMMAND_TIMEOUT_MS;
            const timedOut = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(new MoveFailure('timeout', `move of slot ${slot.index} to ${branch} timed out after ${Math.round(moveTimeoutMs / 1000)} s`));
                }, moveTimeoutMs);
            });
            try {
                sha = await Promise.race([
                    moveSlot({
                        projectRoot,
                        slot,
                        branch,
                        envFiles: input.envFiles ?? [],
                        ...(input.refreshCommand ? { refreshCommand: input.refreshCommand } : {}),
                        gitLock,
                        logger,
                        signal: controller.signal,
                    }),
                    timedOut,
                ]);
            } finally {
                clearTimeout(timer);
            }
            moved = true;
        }
        const gitDir = await privateGitDir(slot.path);
        if (gitDir) await fs.writeFile(path.join(gitDir, LAST_READ_MARKER), `${new Date().toISOString()}\n`, 'utf8');
        return success({ slot: slot.index, path: slot.path, sha, moved, release });
    } catch (error) {
        await release();
        if (error instanceof MoveFailure) {
            logger.warn(`discovery worktree slot ${slot.index}: ${error.stage} failed for ${branch}: ${error.message}`);
            return failure({ stage: error.stage, error: error.message });
        }
        return failure({ stage: 'reset' as const, error: error instanceof Error ? error.message : String(error) });
    }
}
