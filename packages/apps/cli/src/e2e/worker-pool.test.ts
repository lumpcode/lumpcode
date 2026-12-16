import * as fs from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { pollUntil } from '../utils';
import {
    deleteRemoteBranch,
    E2E_GROUP_CRON,
    git,
    listLocalBranches,
    listLocalWorktreesAndLumpBranches,
    pushIntegrationBranch,
    readExecutionQueue,
    remoteBranchFileContent,
    startWorker,
    stopWorkerSafely,
    useE2eProjects,
    waitForRemoteMarker,
    waitForWorkerGone,
    waitForWorkerStatus,
    writeE2eLumpFixture,
    type E2eProject,
} from './harness';

const TEST_TIMEOUT_MS = 420_000;

/** Samples `.lumpcode/discovery/` every 200 ms until stopped; returns the largest number of slot folders seen. */
function watchDiscoveryFolders(project: E2eProject): { stop: () => number } {
    const dir = path.join(project.projectRoot, '.lumpcode', 'discovery');
    let max = 0;
    const timer = setInterval(() => {
        const count = existsSync(dir) ? readdirSync(dir).filter((name) => /^\d+$/.test(name)).length : 0;
        max = Math.max(max, count);
    }, 200);
    return { stop: () => (clearInterval(timer), max) };
}

/** Each feature branch adds its own context (`<NAME>.md`), so every line has work no other line has. */
async function pushFeatureBranches(project: E2eProject, names: string[]): Promise<void> {
    for (const name of names) {
        await pushIntegrationBranch(project, `feature/${name}`, async (root) => {
            await fs.writeFile(path.join(root, `${name.toUpperCase()}.md`), `# ${name}\n`, 'utf-8');
        });
    }
}

describe('E2E worker discovery worktree pool', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('WORKER-P1 more discovery branches (glob) than slots: every line is planned, slots are reused, never more than maxDiscoveryWorktrees discovery worktrees', async () => {
        const lumpName = 'globLump';
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'feature/*'], maxDiscoveryWorktrees: 2, maxParallelRun: 2 },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            lumps: [{ name: lumpName, discoveryBranch: 'feature/*' }],
        });
        await pushFeatureBranches(project, ['a', 'b', 'c']);
        const watcher = watchDiscoveryFolders(project);

        await startWorker(project);
        for (const context of ['A', 'B', 'C', 'README']) {
            await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: context, timeoutMs: 300_000 });
        }

        // Slot 0 is the main worktree: at most one more folder for a pool of two.
        expect(watcher.stop()).toBeLessThanOrEqual(1);
        const status = await waitForWorkerStatus({ project, what: 'slots listed', predicate: (s) => s.discoveryWorktreeSlots.length > 0 });
        expect(status.discoveryWorktreeSlots.length).toBeLessThanOrEqual(2);
        const lines = new Set(readExecutionQueue(project, 'done').filter((item) => item.result?.status === 'pushed').map((item) => item.discoveryBranch));
        expect([...lines].sort()).toEqual(expect.arrayContaining(['feature/a', 'feature/b', 'feature/c']));
    }, TEST_TIMEOUT_MS);

    it('WORKER-P2 maxDiscoveryWorktrees 1: the main worktree alone moves between branches; a change left in it is gone after its next move; each slot sits at the remote sha', async () => {
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'release'], maxDiscoveryWorktrees: 1 },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            lumps: [{ name: 'mainLine', discoveryBranch: 'main' }],
        });
        await pushIntegrationBranch(project, 'release', async (root) => {
            await writeE2eLumpFixture({ projectRoot: root, lumpName: 'releaseLine', configOverrides: { discoveryBranch: 'release', baseBranch: 'release' } });
        });
        // A change left by hand in slot 0.
        await fs.writeFile(path.join(project.projectRoot, 'README.md'), '# changed by hand\n', 'utf-8');

        await startWorker(project);
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'mainLine', contextName: 'README', timeoutMs: 240_000 });
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'releaseLine', contextName: 'README', timeoutMs: 240_000 });
        await stopWorkerSafely(project);
        await waitForWorkerGone(project);

        const discoveryDir = path.join(project.projectRoot, '.lumpcode', 'discovery');
        expect(existsSync(discoveryDir) ? readdirSync(discoveryDir).filter((name) => /^\d+$/.test(name)) : []).toEqual([]);
        const branch = git('symbolic-ref --short HEAD', project.projectRoot);
        expect(['main', 'release']).toContain(branch);
        expect(git('rev-parse HEAD', project.projectRoot)).toBe(git(`rev-parse ${branch}`, project.remoteDir));
        expect(git('status --porcelain --untracked-files=no', project.projectRoot)).toBe('');
        expect(await fs.readFile(path.join(project.projectRoot, 'README.md'), 'utf-8')).toBe('# e2e\n');
    }, TEST_TIMEOUT_MS);

    it('WORKER-P3 a new worktree gets the main worktree\'s .env files, and none from node_modules', async () => {
        const lumpName = 'envLump';
        const marker = JSON.stringify(`.lumpcode/e2e-markers/${lumpName}/`);
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', envFiles: ['**/.env'] },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            extraFiles: { '.gitignore': '.env\nnode_modules/\n' },
            lumps: [{
                name: lumpName,
                useE2eAgent: false,
                workflowSource: `async ({ context, shell }: any) => {
    await shell({
      executable: process.env.LUMPCODE_E2E_NODE || 'node',
      args: ['-e', 'const fs=require("node:fs"),path=require("node:path");const file=process.env.MARKER;fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({env:fs.existsSync(".env")?fs.readFileSync(".env","utf8"):null,nested:fs.existsSync("node_modules/pkg/.env")}));'],
    }, { env: { MARKER: ${marker} + context.name + '.done' } });
  }`,
            }],
        });
        await fs.writeFile(path.join(project.projectRoot, '.env'), 'SECRET=main\n', 'utf-8');
        await fs.mkdir(path.join(project.projectRoot, 'node_modules', 'pkg'), { recursive: true });
        await fs.writeFile(path.join(project.projectRoot, 'node_modules', 'pkg', '.env'), 'NESTED=1\n', 'utf-8');

        await startWorker(project);
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'README', timeoutMs: 180_000 });

        const seen = JSON.parse(remoteBranchFileContent({ remoteDir: project.remoteDir, branch: `lump/${lumpName}/README`, filePath: `.lumpcode/e2e-markers/${lumpName}/README.done` })) as { env: string | null; nested: boolean };
        expect(seen).toEqual({ env: 'SECRET=main\n', nested: false });
        // The ignored .env never reaches the remote.
        expect(() => remoteBranchFileContent({ remoteDir: project.remoteDir, branch: `lump/${lumpName}/README`, filePath: '.env' })).toThrow();
    }, TEST_TIMEOUT_MS);

    it('WORKER-P4 after many runs no local lump/* branch is left outside a worktree; a discovery branch deleted on the remote loses its local branch at the next supervisor pass', async () => {
        const lumpName = 'manyLump';
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'release'], maxDiscoveryWorktrees: 2, maxParallelRun: 2 },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            extraFiles: { 'B.md': '# b\n', 'C.md': '# c\n', 'D.md': '# d\n' },
            lumps: [{ name: lumpName }],
        });
        await pushIntegrationBranch(project, 'release', async (root) => {
            await writeE2eLumpFixture({ projectRoot: root, lumpName: 'releaseLine', configOverrides: { discoveryBranch: 'release', baseBranch: 'release' } });
        });

        await startWorker(project);
        for (const context of ['README', 'B', 'C', 'D']) {
            await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: context, timeoutMs: 240_000 });
        }
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName: 'releaseLine', contextName: 'README', timeoutMs: 240_000 });
        await pollUntil({
            timeoutMs: 60_000,
            intervalMs: 500,
            timeoutError: () => new Error(`lump branches left: ${JSON.stringify(listLocalWorktreesAndLumpBranches(project.projectRoot))}`),
            poll: () => {
                const { worktrees, lumpBranches } = listLocalWorktreesAndLumpBranches(project.projectRoot);
                return readExecutionQueue(project, 'running').length === 0 && lumpBranches.length === 0 && !worktrees.some((tree) => tree.includes('.lumpcode/worktrees')) ? true : undefined;
            },
        });

        expect(listLocalBranches(project.projectRoot)).toContain('release');
        deleteRemoteBranch({ remoteDir: project.remoteDir, branch: 'release' });
        await pollUntil({
            timeoutMs: 150_000,
            intervalMs: 1_000,
            timeoutError: () => new Error(`release still local: ${listLocalBranches(project.projectRoot).join(', ')}`),
            poll: () => (listLocalBranches(project.projectRoot).includes('release') ? undefined : true),
        });
    }, TEST_TIMEOUT_MS);
});
