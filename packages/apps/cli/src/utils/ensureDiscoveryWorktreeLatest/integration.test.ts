import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { createSpyLogger } from '../../testing/createSpyLogger';
import { execGit } from '../execGit';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';
import { discoverySlotPath, ensureDiscoveryWorktreeLatest, readRefreshedMarker } from './main';

describe('ensureDiscoveryWorktreeLatest', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;
    let refreshLog: string;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'discovery-pool-', gitignore: ['.env'] });
        refreshLog = path.join(project.projectRoot, '..', `refresh-${path.basename(project.projectRoot)}.log`);
        execGit('push -q origin main:feature', project.projectRoot);
        execGit('push -q origin main:other', project.projectRoot);
    });

    afterEach(async () => {
        await fs.rm(refreshLog, { force: true });
        await project.cleanup();
    });

    function ensure(branch: string, extra: Partial<Parameters<typeof ensureDiscoveryWorktreeLatest>[0]> = {}) {
        return ensureDiscoveryWorktreeLatest({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            branch,
            maxDiscoveryWorktrees: 2,
            refreshCommand: `echo "$PWD" >> '${refreshLog}'`,
            logger: createSpyLogger(),
            ...extra,
        });
    }

    async function refreshRuns(): Promise<string[]> {
        return (await fs.readFile(refreshLog, 'utf8').catch(() => '')).split('\n').filter(Boolean);
    }

    function originSha(branch: string): string {
        return execGit(`ls-remote origin refs/heads/${branch}`, project.projectRoot).split(/\s+/)[0]!;
    }

    it('creates slot 1 at .lumpcode/discovery/1/ with the branch checked out at origin and the marker written', async () => {
        const result = await ensure('feature');
        expect(result.success).toBe(true);
        if (!result.success) return;
        const slotPath = path.join(project.projectRoot, '.lumpcode', 'discovery', '1');
        expect(result.data).toMatchObject({ slot: 1, path: slotPath, sha: originSha('feature'), moved: true });
        expect(execGit('symbolic-ref --short HEAD', slotPath)).toBe('feature');
        expect(execGit('rev-parse HEAD', slotPath)).toBe(originSha('feature'));
        expect(await readRefreshedMarker(slotPath)).toEqual({ branch: 'feature', sha: originSha('feature') });
        expect(await refreshRuns()).toHaveLength(1);
        // The main worktree did not move.
        expect(execGit('symbolic-ref --short HEAD', project.projectRoot)).toBe('main');
        await result.data.release();
    });

    it('does nothing at the same sha: no second refreshCommand', async () => {
        const first = await ensure('feature');
        if (!first.success) throw new Error(first.data.error);
        await first.data.release();
        const second = await ensure('feature');
        expect(second.success && second.data.moved).toBe(false);
        expect(second.success && second.data.slot).toBe(1);
        if (second.success) await second.data.release();
        expect(await refreshRuns()).toHaveLength(1);
    });

    it('chooses the slot already holding the branch, the main worktree included', async () => {
        const result = await ensure('main');
        expect(result.success && result.data.slot).toBe(0);
        if (result.success) await result.data.release();
    });

    it('otherwise takes the least recently used free slot, and never creates more than maxDiscoveryWorktrees', async () => {
        const feature = await ensure('feature');
        if (!feature.success) throw new Error(feature.data.error);
        await feature.data.release();
        // Slot 1 was read last: slot 0 (the main worktree) is the least recently used.
        const other = await ensure('other');
        expect(other.success && other.data.slot).toBe(0);
        if (other.success) await other.data.release();
        expect(execGit('symbolic-ref --short HEAD', project.projectRoot)).toBe('other');
        // Now slot 1 is the least recently used.
        const main = await ensure('main');
        expect(main.success && main.data.slot).toBe(1);
        if (main.success) await main.data.release();
        await expect(fs.access(discoverySlotPath({ projectRoot: project.projectRoot, index: 2 }))).rejects.toThrow();
    });

    it('copies envFiles into a linked slot, never into slot 0', async () => {
        await fs.writeFile(path.join(project.projectRoot, '.env'), 'SECRET=1\n');
        const logger = createSpyLogger();
        const linked = await ensure('feature', { envFiles: ['.env'], logger });
        if (!linked.success) throw new Error(linked.data.error);
        await linked.data.release();
        expect(await fs.readFile(path.join(linked.data.path, '.env'), 'utf8')).toBe('SECRET=1\n');

        const slot0Logger = createSpyLogger();
        const slot0 = await ensure('other', { envFiles: ['.env'], logger: slot0Logger, maxDiscoveryWorktrees: 1 });
        if (!slot0.success) throw new Error(slot0.data.error);
        await slot0.data.release();
        expect(slot0.data.slot).toBe(0);
        const verboseLines = slot0Logger.verbose.mock.calls.map(([line]) => line);
        expect(verboseLines.some((line) => line.includes('envFiles copied'))).toBe(false);
    });

    it('waits for a held slot, then takes it once released', async () => {
        const held = await acquireDiscoveryWorktreeSlotLock({
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            index: 0,
            mode: 'fail',
        });
        if (!held.success) throw new Error('expected the slot lock');
        let settled = false;
        const waiting = ensure('main', { maxDiscoveryWorktrees: 1, slotWaitTimeoutMs: 20_000 }).then((result) => {
            settled = true;
            return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(settled).toBe(false);
        await held.data();
        const result = await waiting;
        expect(result.success && result.data.slot).toBe(0);
        if (result.success) await result.data.release();
    });

    it('gives up after the delay when every slot stays held', async () => {
        const held = await acquireDiscoveryWorktreeSlotLock({
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            index: 0,
            mode: 'fail',
        });
        if (!held.success) throw new Error('expected the slot lock');
        const result = await ensure('feature', { maxDiscoveryWorktrees: 1, slotWaitTimeoutMs: 400 });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.data.stage).toBe('timeout');
        await held.data();
    });

    it('two concurrent calls for a branch no slot holds end on the same slot; the second never fails', async () => {
        // Both see no holder and lock two different free slots; the first checkout wins under the
        // git lock and the other call picks again, then waits for the winner's slot.
        const calls = [ensure('feature', { maxDiscoveryWorktrees: 3 }), ensure('feature', { maxDiscoveryWorktrees: 3 })];
        const first = await Promise.race(calls.map((call, index) => call.then((result) => ({ result, index }))));
        expect(first.result.success).toBe(true);
        if (first.result.success) await first.result.data.release();
        const second = await calls[1 - first.index]!;
        expect(second.success).toBe(true);
        if (!first.result.success || !second.success) return;
        await second.data.release();

        expect(second.data.path).toBe(first.result.data.path);
        expect(second.data.moved).toBe(false);
        expect(await refreshRuns()).toHaveLength(1);
        const branchHolders = execGit('worktree list --porcelain', project.projectRoot)
            .split('\n')
            .filter((line) => line === 'branch refs/heads/feature');
        expect(branchHolders).toHaveLength(1);
    });

    it('an abort during refreshCommand kills it and frees the slot once the move has stopped', async () => {
        const controller = new AbortController();
        const pending = ensure('feature', { refreshCommand: 'sleep 30', signal: controller.signal });
        const slotPath = discoverySlotPath({ projectRoot: project.projectRoot, index: 1 });
        for (let i = 0; i < 200 && !(await fs.stat(path.join(slotPath, '.git')).catch(() => undefined)); i++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
        const startedAt = Date.now();
        controller.abort();

        const aborted = await pending;
        expect(aborted.success).toBe(false);
        if (!aborted.success) expect(aborted.data.stage).toBe('timeout');
        expect(Date.now() - startedAt).toBeLessThan(15_000);
        expect(await readRefreshedMarker(slotPath)).toBeUndefined();
        // The slot is free again: the next call takes it and redoes the move.
        const next = await ensure('feature');
        expect(next.success && next.data.slot).toBe(1);
        if (next.success) await next.data.release();
    });

    it('returns the refreshCommand stage and leaves no marker; the next holder redoes the move', async () => {
        const failed = await ensure('feature', { refreshCommand: 'exit 3' });
        expect(failed.success).toBe(false);
        if (!failed.success) expect(failed.data.stage).toBe('refreshCommand');
        const slotPath = discoverySlotPath({ projectRoot: project.projectRoot, index: 1 });
        expect(await readRefreshedMarker(slotPath)).toBeUndefined();

        // The move died between reset and refresh: the next call moves again and refreshes.
        const redone = await ensure('feature');
        expect(redone.success && redone.data.moved).toBe(true);
        if (redone.success) await redone.data.release();
        expect(await refreshRuns()).toHaveLength(1);
        expect(await readRefreshedMarker(slotPath)).toEqual({ branch: 'feature', sha: originSha('feature') });
    });

    it('returns the fetch stage for a branch missing on origin and releases the slot', async () => {
        const failed = await ensure('missing');
        expect(failed.success).toBe(false);
        if (!failed.success) expect(failed.data.stage).toBe('fetch');
        const again = await ensure('main', { maxDiscoveryWorktrees: 1, slotWaitTimeoutMs: 1_000 });
        expect(again.success).toBe(true);
        if (again.success) await again.data.release();
    });

    it('follows a force-push and discards changes left in the slot', async () => {
        const first = await ensure('feature');
        if (!first.success) throw new Error(first.data.error);
        await first.data.release();
        await fs.writeFile(path.join(first.data.path, '.gitignore'), 'local edit\n');

        // Rewrite the tip (same parent, another sha) and force-push it.
        execGit('switch -q -c rewrite', project.projectRoot);
        execGit('commit -q --amend --allow-empty -m rewritten', project.projectRoot);
        execGit('push -q -f origin rewrite:feature', project.projectRoot);
        execGit('switch -q main', project.projectRoot);

        const second = await ensure('feature');
        if (!second.success) throw new Error(second.data.error);
        await second.data.release();
        expect(second.data).toMatchObject({ slot: 1, moved: true, sha: originSha('feature') });
        expect(execGit('rev-parse HEAD', second.data.path)).toBe(originSha('feature'));
        expect(execGit('status --porcelain', second.data.path)).toBe('');
    });

    it('writes /.lumpcode/discovery/ and /.lumpcode/worktrees/ to .git/info/exclude once', async () => {
        const feature = await ensure('feature');
        if (feature.success) await feature.data.release();
        await fs.rm(discoverySlotPath({ projectRoot: project.projectRoot, index: 1 }), { recursive: true, force: true });
        execGit('worktree prune', project.projectRoot);
        const again = await ensure('feature');
        if (again.success) await again.data.release();
        const exclude = await fs.readFile(path.join(project.projectRoot, '.git', 'info', 'exclude'), 'utf8');
        const lines = exclude.split('\n');
        expect(lines.filter((line) => line === '/.lumpcode/discovery/')).toHaveLength(1);
        expect(lines.filter((line) => line === '/.lumpcode/worktrees/')).toHaveLength(1);
    });
});
