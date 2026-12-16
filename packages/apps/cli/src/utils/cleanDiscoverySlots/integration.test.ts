import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { discoverySlotPath } from '../ensureDiscoveryWorktreeLatest';
import { execGit } from '../execGit';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';
import { cleanDiscoverySlots } from './main';

describe('cleanDiscoverySlots', () => {
    let project: OrchestratorProject;
    let gitLock: GitCommonDirLockContext;

    beforeEach(async () => {
        project = await createOrchestratorProject({ prefix: 'clean-slots-' });
        gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
    });

    afterEach(async () => {
        await project.cleanup();
    });

    /** A slot the way the pool makes it: `worktree add -B <b> <slot> origin/<b>`, tracking its upstream. */
    async function slot(index: number, branch: string): Promise<string> {
        await project.push(branch, {});
        execGit('fetch -q origin', project.projectRoot);
        const slotPath = discoverySlotPath({ projectRoot: project.projectRoot, index });
        execGit(`worktree add -q --track -B ${branch} "${slotPath}" origin/${branch}`, project.projectRoot);
        return slotPath;
    }

    const clean = (poolSize: number) =>
        cleanDiscoverySlots({ projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, poolSize, gitLock });
    const headOf = (slotPath: string) => execGit('rev-parse --abbrev-ref HEAD', slotPath);

    it('detaches a slot whose branch was deleted on the remote (after a ref refresh); a slot on a live branch stays', async () => {
        const gone = await slot(1, 'feature/gone');
        const kept = await slot(2, 'feature/kept');
        execGit('push -q origin --delete feature/gone', project.authorDir);
        expect((await refreshRemoteTrackingRefs({ projectRoot: project.projectRoot, gitLock })).success).toBe(true);

        const cleaned = await clean(3);

        expect(cleaned).toEqual({ success: true, data: { detached: [1], removed: [], skipped: [] } });
        expect(headOf(gone)).toBe('HEAD');
        expect(headOf(kept)).toBe('feature/kept');
        expect(headOf(project.projectRoot)).toBe('main');
    });

    it('with maxDiscoveryWorktrees lowered from 3 to 1, removes slots 1 and 2 (worktree and folder) and keeps slot 0', async () => {
        const one = await slot(1, 'feature/one');
        const two = await slot(2, 'feature/two');

        const cleaned = await clean(1);

        expect(cleaned.data).toMatchObject({ removed: [1, 2] });
        expect(existsSync(one)).toBe(false);
        expect(existsSync(two)).toBe(false);
        expect(project.worktrees().map((worktree) => worktree.branch)).toEqual(['main']);
        expect(existsSync(project.projectRoot)).toBe(true);
    });

    it('leaves a slot whose lock is held as it is until the lock is free', async () => {
        const one = await slot(1, 'feature/one');
        const held = await acquireDiscoveryWorktreeSlotLock({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, index: 1, mode: 'fail' });
        if (!held.success) throw new Error('lock');

        expect((await clean(1)).data).toMatchObject({ removed: [], skipped: [1] });
        expect(existsSync(one)).toBe(true);

        await held.data();
        expect((await clean(1)).data).toMatchObject({ removed: [1], skipped: [] });
        expect(existsSync(one)).toBe(false);
    });
});
