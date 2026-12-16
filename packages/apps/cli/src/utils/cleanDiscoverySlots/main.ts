import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import { discoverySlotPath } from '../ensureDiscoveryWorktreeLatest';
import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
    return new Promise((resolve) => {
        execFile('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
            resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
        });
    });
}

/** Slot indexes present on disk: 0 (the main worktree) and every `.lumpcode/discovery/<n>/`. */
async function listSlotIndexes(projectRoot: string): Promise<number[]> {
    const names = await fs.readdir(path.join(projectRoot, '.lumpcode', 'discovery')).catch(() => [] as string[]);
    const indexes = names.filter((name) => /^[1-9]\d*$/.test(name)).map(Number);
    return [0, ...indexes.sort((a, b) => a - b)];
}

export type CleanDiscoverySlotsResult = { detached: number[]; removed: number[]; skipped: number[] };

/**
 * Supervisor cleanup of the discovery worktree pool (decisions 5, 6a). For each slot, under its
 * slot lock taken without waiting (held: skipped until the next pass), then the git lock for the
 * git commands: a slot at an index at or above `poolSize` (the pool size the supervisor computed
 * when it launched the orchestrator; `maxDiscoveryWorktrees` was lowered) is removed (`git
 * worktree remove -f -f`, its private git dir and markers with it, then its folder); a slot whose
 * branch is gone on the remote (its upstream tracking ref deleted by a ref refresh) is detached,
 * so `pruneLocalBranches` can delete that branch. Slot 0, the main worktree, is never removed.
 */
export async function cleanDiscoverySlots(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    poolSize: number;
    gitLock: GitCommonDirLockContext;
    logger?: Logger;
}): Promise<Success<CleanDiscoverySlotsResult> | Failure<string>> {
    const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
    const result: CleanDiscoverySlotsResult = { detached: [], removed: [], skipped: [] };
    const errors: string[] = [];
    for (const index of await listSlotIndexes(projectRoot)) {
        const lock = await acquireDiscoveryWorktreeSlotLock({ globalConfigFolderPath, projectName, index, mode: 'fail' });
        if (!lock.success) {
            result.skipped.push(index);
            continue;
        }
        try {
            const slotPath = discoverySlotPath({ projectRoot, index });
            const done = await withGitCommonDirLock({
                lock: { ...input.gitLock, gitCwd: projectRoot },
                fn: async (): Promise<Success<void> | Failure<string>> => {
                    if (index !== 0 && index >= input.poolSize) {
                        const removed = await runGit(projectRoot, ['worktree', 'remove', '-f', '-f', slotPath]);
                        await fs.rm(slotPath, { recursive: true, force: true });
                        await runGit(projectRoot, ['worktree', 'prune']);
                        result.removed.push(index);
                        logger?.info(`removed discovery worktree slot ${index} (pool size ${input.poolSize})${removed.success ? '' : `: ${removed.data}`}`);
                        return success(undefined);
                    }
                    // A folder that is not a worktree would resolve to the main repo's HEAD.
                    if (index !== 0 && !(await fs.stat(path.join(slotPath, '.git')).then(() => true, () => false))) return success(undefined);
                    const head = await runGit(slotPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
                    const branch = head.success ? head.data.trim() : '';
                    if (!branch) return success(undefined);
                    const track = await runGit(slotPath, ['for-each-ref', '--format=%(upstream:track)', `refs/heads/${branch}`]);
                    if (!track.success || track.data.trim() !== '[gone]') return success(undefined);
                    const detached = await runGit(slotPath, ['switch', '--detach', '--discard-changes', '-q']);
                    if (!detached.success) return detached;
                    result.detached.push(index);
                    logger?.info(`discovery worktree slot ${index}: ${branch} is gone on the remote, slot detached`);
                    return success(undefined);
                },
            });
            if (!done.success) errors.push(`slot ${index}: ${typeof done.data === 'string' ? done.data : done.data.message}`);
            else if (!done.data.success) errors.push(`slot ${index}: ${done.data.data}`);
        } finally {
            await lock.data();
        }
    }
    return errors.length > 0 ? failure(errors.join('; ')) : success(result);
}
