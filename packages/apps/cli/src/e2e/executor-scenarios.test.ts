import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createExecutorProject, writingLumpConfig } from '../testing/executorProject';
import { executionWorktreePath } from '../utils/executionWorktree';
import { spawnInternalEntry } from '../utils/internalEntry';
import { killExecutionLeftovers } from '../utils/killExecutionLeftovers';
import { pollUntil } from '../utils/pollUntil';
import type { ExecutorLeftovers } from '../types/LumpExecution';
import { resolveE2eCliInvocation, subprocessEnv } from './harness';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

/** The CLI bundle the bin runs: the executor is that bundle with LUMPCODE_INTERNAL_ENTRY=executor (no command). */
function cliBundlePath(): string {
    const bin = resolveE2eCliInvocation().argsPrefix[0]!;
    return path.resolve(path.dirname(bin), '..', 'dist', 'index.js');
}

function callAlive(call: ExecutorLeftovers['calls'][number]): boolean {
    if ('scope' in call) {
        try {
            execFileSync('systemctl', ['--user', 'is-active', '--quiet', call.scope]);
            return true;
        } catch {
            return false;
        }
    }
    try {
        process.kill(-call.pgid, 0);
        return true;
    } catch {
        return false;
    }
}

function startExecutor(project: Project, lumpExecutionId: string) {
    const child = spawnInternalEntry({
        entry: 'executor',
        entryScript: cliBundlePath(),
        cwd: project.projectRoot,
        // As a dispatcher would start it: the CLI environment, without the test runner's markers.
        env: subprocessEnv(project.globalConfigFolderPath),
        input: { lumpExecutionId, projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath },
    });
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    return { child, exited };
}

describe('E2E executor scenarios', () => {
    let project: Project | undefined;

    afterEach(async () => {
        await project?.cleanup();
        project = undefined;
    });

    it('EXEC-S1 the executor entry runs a queued LumpExecution to push and leaves no worktree or local lump/ branch', async () => {
        project = await createExecutorProject({ prefix: 'e2e-executor-push-' });
        await project.writeLump('e2eLump', writingLumpConfig({ contexts: [{ name: 'README', variables: { v: 'x' } }] }));
        await project.queue.enqueue(project.lumpExecution({ id: 'le-e2epush1', lumpName: 'e2eLump', contextNames: ['README'] }));

        const { exited } = startExecutor(project, 'le-e2epush1');

        expect(await exited).toBe(0);
        const [done] = await project.queue.list('done');
        expect(done?.item.result?.status, done?.item.result?.message).toBe('pushed');
        expect(project.remoteBranches()).toContain('lump/e2eLump/README');
        expect(existsSync(executionWorktreePath({ projectRoot: project.projectRoot, branch: 'lump/e2eLump/README' }))).toBe(false);
        expect(project.localBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    });

    // POSIX process groups and kill -9: Windows has neither, so the leftovers cannot be tracked there.
    it.skipIf(process.platform === 'win32')('EXEC-S2 kill -9 of the executor mid-agent leaves its call alive until killExecutionLeftovers kills it and removes the worktree; nothing pushes afterwards', async () => {
        project = await createExecutorProject({ prefix: 'e2e-executor-kill-' });
        await project.writeLump('slowLump', `export default {
  getContextListFn: () => [{ name: 'slow', variables: {} }],
  async workflow({ shell }) {
    await shell('sleep 20 && echo late > late.txt');
    return { message: 'done' };
  },
};
`);
        await project.queue.enqueue(project.lumpExecution({ id: 'le-e2ekill1', lumpName: 'slowLump', contextNames: ['slow'] }));
        const { exited } = startExecutor(project, 'le-e2ekill1');
        const p = project;

        const running = await pollUntil({
            timeoutMs: 60_000,
            intervalMs: 50,
            timeoutError: 'the executor never recorded its call',
            poll: async () => {
                const [entry] = await p.queue.list('running');
                return entry?.item.leftovers?.calls.length ? entry : undefined;
            },
        });
        const leftovers = running.item.leftovers!;
        process.kill(running.owner!.pid, 'SIGKILL');
        await exited;

        // The executor is gone; its call is not (own process group or scope).
        expect(leftovers.calls.every(callAlive)).toBe(true);
        expect(existsSync(leftovers.worktreePath)).toBe(true);

        await killExecutionLeftovers({
            projectRoot: project.projectRoot,
            lumpExecutionId: 'le-e2ekill1',
            leftovers,
            gitLock: { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 'slowLump', lockMode: 'wait' },
        });

        expect(await pollUntil({ timeoutMs: 5_000, intervalMs: 50, poll: () => leftovers.calls.every((call) => !callAlive(call)) })).toBe(true);
        expect(existsSync(leftovers.worktreePath)).toBe(false);
        expect(project.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    });
});
