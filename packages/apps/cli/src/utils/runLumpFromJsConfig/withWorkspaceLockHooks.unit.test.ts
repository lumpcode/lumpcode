import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import type { SetupWorkspaceFn } from '@lumpcode/core';

import { noopLogger } from '../noopLogger';

import { acquireWorkspacePathLock } from '../workspacePathLock';
import {
    createWorkspaceLockSession,
    releaseWorkspaceLockSession,
    releaseWorkspaceLockSessionSync,
    withWorkspaceLockHooks,
} from './withWorkspaceLockHooks';

describe('withWorkspaceLockHooks', () => {
    let globalConfigFolderPath: string;
    let executionWorkspacePath: string;

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-lock-hooks-'));
        executionWorkspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-lock-hooks-exec-'));
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        await fs.rm(executionWorkspacePath, { recursive: true, force: true });
    });

    const setupInput = {
        baseBranch: 'main',
        branchName: 'lump/my-lump/ctx1',
        contextList: [{ name: 'ctx1', variables: {} }],
    };

    function makeInnerSetup(): SetupWorkspaceFn {
        return async () => ({
            command: 'echo setup',
            workspacePath: executionWorkspacePath,
        });
    }

    function makeCtx(overrides: Partial<Parameters<typeof withWorkspaceLockHooks>[0]['ctx']> = {}) {
        return {
            mode: 'shared' as const,
            executionWorkspacePath,
            globalConfigFolderPath,
            lumpName: 'my-lump',
            logger: noopLogger,
            ...overrides,
        };
    }

    it('acquires path lock for shared mode', async () => {
        const session = createWorkspaceLockSession();
        const wrapped = withWorkspaceLockHooks({
            setupWorkspaceFn: makeInnerSetup(),
            session,
            ctx: makeCtx(),
        });

        await wrapped(setupInput);

        expect(session.releaseBranchPathLock).toBeTypeOf('function');

        await releaseWorkspaceLockSession(session);
    });

    it('shared mode ignores worktree strategy on a non-lump branch', async () => {
        const session = createWorkspaceLockSession();
        const wrapped = withWorkspaceLockHooks({
            setupWorkspaceFn: makeInnerSetup(),
            session,
            ctx: makeCtx(),
        });

        await expect(
            wrapped({
                ...setupInput,
                branchName: 'feature/shared-in-place-run',
            }),
        ).resolves.toMatchObject({ workspacePath: executionWorkspacePath });

        expect(session.releaseBranchPathLock).toBeTypeOf('function');

        await releaseWorkspaceLockSession(session);
    });

    it('waits for another run holding the checkout path lock, then runs setup', async () => {
        const held = await acquireWorkspacePathLock({
            globalConfigFolderPath,
            workspacePath: executionWorkspacePath,
            lumpName: 'other-run',
            mode: 'fail',
        });
        expect(held.success).toBe(true);
        if (!held.success) throw new Error('unreachable');
        const session = createWorkspaceLockSession();
        let innerCalled = false;
        const wrapped = withWorkspaceLockHooks({
            setupWorkspaceFn: async (input) => {
                innerCalled = true;
                return makeInnerSetup()(input);
            },
            session,
            ctx: makeCtx(),
        });

        const waiting = wrapped(setupInput);
        await held.data();
        await waiting;

        expect(innerCalled).toBe(true);
        expect(session.releaseBranchPathLock).toBeTypeOf('function');
        await releaseWorkspaceLockSession(session);
    });

    it('releaseWorkspaceLockSessionSync clears held path locks', async () => {
        const session = createWorkspaceLockSession();
        const wrapped = withWorkspaceLockHooks({
            setupWorkspaceFn: makeInnerSetup(),
            session,
            ctx: makeCtx(),
        });
        await wrapped(setupInput);
        expect(session.releaseBranchPathLock).toBeTypeOf('function');

        releaseWorkspaceLockSessionSync(session);
        expect(session.releaseBranchPathLock).toBeUndefined();

        const reacquired = await acquireWorkspacePathLock({
            globalConfigFolderPath,
            workspacePath: executionWorkspacePath,
            lumpName: 'after-sync',
            mode: 'fail',
        });
        expect(reacquired.success).toBe(true);
        if (reacquired.success) await reacquired.data();
    });
});
