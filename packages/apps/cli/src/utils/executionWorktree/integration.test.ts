import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import {
    addLockedExecutionWorktree,
    cUnquote,
    executionWorktreePath,
    findExecutionWorktree,
    listExecutionWorktrees,
    removeExecutionWorktree,
} from './main';

describe('executionWorktree', () => {
    let dirs: Awaited<ReturnType<typeof createTempTestDirs<{ prefix: string }>>>;
    let gitLock: GitCommonDirLockContext;

    beforeEach(async () => {
        dirs = await createTempTestDirs({ prefix: 'exec-worktree-' });
        initBareRemoteAndCheckout({ projectRoot: dirs.projectRoot, remoteDir: dirs.remoteDir });
        gitLock = { globalConfigFolderPath: dirs.globalConfigFolderPath, gitCwd: dirs.projectRoot, lumpName: 'l', lockMode: 'wait' };
    });

    afterEach(async () => {
        await removeTempTestDirs(dirs);
    });

    const reason = (lumpExecutionId: string) => ({ pid: 4242, startId: '777', lumpExecutionId });

    it('executionWorktreePath is .lumpcode/worktrees/<branch>/', () => {
        expect(executionWorktreePath({ projectRoot: '/p', branch: 'lump/l/ctx' })).toBe(path.join('/p', '.lumpcode', 'worktrees', 'lump', 'l', 'ctx'));
        expect(() => executionWorktreePath({ projectRoot: '/p', branch: 'lump/../x' })).toThrow();
    });

    it('addLockedExecutionWorktree creates the worktree detached and locked in one call, parent folders created', async () => {
        const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
        const sha = execGit('rev-parse HEAD', dirs.projectRoot);

        const added = await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha, reason: reason('le-a'), gitLock });

        expect(added.success).toBe(true);
        const found = await findExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath });
        expect(found.success && found.data).toMatchObject({ locked: true, head: sha, owner: reason('le-a') });
        expect(found.success && found.data?.branch).toBeUndefined();
        // No unlocked moment: the add itself takes the lock (git writes `locked` before checkout).
        expect(execGit('worktree list --porcelain', dirs.projectRoot)).toMatch(/locked "\{\\"pid\\":4242/);
    });

    it('fails when the path is already a worktree', async () => {
        const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
        const sha = execGit('rev-parse HEAD', dirs.projectRoot);
        expect((await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha, reason: reason('le-a'), gitLock })).success).toBe(true);
        expect((await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha, reason: reason('le-b'), gitLock })).success).toBe(false);
    });

    it('listExecutionWorktrees parses a C-quoted JSON lock reason', async () => {
        const worktreePath = path.join(dirs.projectRoot, '.lumpcode', 'worktrees', 'quoted');
        execGit(`worktree add --detach --lock --reason '{"pid":1,"startId":"s","lumpExecutionId":"le-é"}' ${worktreePath} HEAD`, dirs.projectRoot);

        const listed = await listExecutionWorktrees({ projectRoot: dirs.projectRoot });

        expect(listed.success).toBe(true);
        const entry = listed.success ? listed.data.find((w) => w.path.endsWith('quoted')) : undefined;
        expect(entry?.lockReason).toBe('{"pid":1,"startId":"s","lumpExecutionId":"le-é"}');
        expect(entry?.owner).toEqual({ pid: 1, startId: 's', lumpExecutionId: 'le-é' });
        expect(cUnquote('"a\\\\b\\"c\\303\\251"')).toBe('a\\b"cé');
        expect(cUnquote('plain')).toBe('plain');
    });

    it('removeExecutionWorktree keeps a worktree whose lock reason names another LumpExecution', async () => {
        const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
        await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha: 'HEAD', reason: reason('le-new'), gitLock });

        const removed = await removeExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, gitLock, expectedLumpExecutionId: 'le-old' });

        expect(removed.success && removed.data).toBe('otherOwner');
        expect(existsSync(worktreePath)).toBe(true);
    });

    it('removeExecutionWorktree with onlyIfUnowned keeps a worktree locked by the time it holds the git lock', async () => {
        const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
        await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha: 'HEAD', reason: reason('le-live'), gitLock });

        const removed = await removeExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, gitLock, onlyIfUnowned: true });

        expect(removed.success && removed.data).toBe('otherOwner');
        expect(existsSync(worktreePath)).toBe(true);
    });

    it('removal unlocks and removes the worktree and deletes its local lump/ branch', async () => {
        const worktreePath = executionWorktreePath({ projectRoot: dirs.projectRoot, branch: 'lump/l/a' });
        await addLockedExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, sha: 'HEAD', reason: reason('le-a'), gitLock });
        execGit('switch -C lump/l/a origin/main', worktreePath);

        const removed = await removeExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, gitLock, expectedLumpExecutionId: 'le-a' });

        expect(removed.success && removed.data).toBe('removed');
        expect(existsSync(worktreePath)).toBe(false);
        expect(execGit('branch --list lump/l/a', dirs.projectRoot)).toBe('');
        expect((await removeExecutionWorktree({ projectRoot: dirs.projectRoot, worktreePath, gitLock, expectedLumpExecutionId: 'le-a' })).success).toBe(true);
    });
});
