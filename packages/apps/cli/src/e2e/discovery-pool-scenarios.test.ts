import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
    expectCliOk,
    git,
    lumpBranchName,
    remoteHasBranch,
    runE2eCli,
    useE2eProjects,
    type E2eProject,
} from './harness';

/** A second clone of the remote, to push as another machine would. */
async function withClone(project: E2eProject, fn: (clone: string) => Promise<void>): Promise<void> {
    const clone = path.join(project.homeDir, `clone-${Date.now()}`);
    git(`clone -q -b main ${project.remoteDir} ${clone}`, project.homeDir);
    git('config user.email e2e@t.com', clone);
    git('config user.name E2E', clone);
    try {
        await fn(clone);
    } finally {
        await fs.rm(clone, { recursive: true, force: true });
    }
}

function contextNamesOf(result: Awaited<ReturnType<typeof runE2eCli>>): string[] {
    const contexts = (result.json.data as { contexts?: Array<{ name: string }> } | undefined)?.contexts ?? [];
    return contexts.map((context) => context.name).sort();
}

describe('E2E discovery worktree pool scenarios', () => {
    const { createProject } = useE2eProjects();

    it('POOL-S1 runs on two discovery branches reuse the slots: no third slot, no second refreshCommand at a current marker', async () => {
        const lumpName = 'poolLump';
        const refreshLog = 'refresh.log';
        const project = await createProject({
            localJson: { primaryBranch: 'main', primaryBranches: ['main', 'feature/*'], maxDiscoveryWorktrees: 2 } as never,
            // Node, not sh: the same command runs under cmd.exe on Windows.
            projectJson: {
                refreshCommand: `node -e "require('fs').appendFileSync(require('path').join(process.env.HOME || require('os').homedir(), '${refreshLog}'), process.cwd() + '\\n')"`,
            },
            lumps: [{ name: lumpName, discoveryBranch: 'feature/*' }],
            extraFiles: { 'A.md': '# a\n', 'B.md': '# b\n' },
        });
        git('push -q origin main:feature/a main:feature/b', project.projectRoot);

        for (const branch of ['feature/a', 'feature/b', 'feature/a']) {
            expectCliOk(await runE2eCli({ project, args: ['run', lumpName, '--discoveryBranch', branch, '--json'] }), `run on ${branch}`);
        }

        expect(await fs.readdir(path.join(project.projectRoot, '.lumpcode', 'discovery'))).toEqual(['1']);
        expect(git('symbolic-ref --short HEAD', path.join(project.projectRoot, '.lumpcode', 'discovery', '1'))).toBe('feature/a');
        // Slot 0 (the main worktree) was the least recently used slot for feature/b.
        expect(git('symbolic-ref --short HEAD', project.projectRoot)).toBe('feature/b');
        const refreshes = (await fs.readFile(path.join(project.homeDir, refreshLog), 'utf8')).split('\n').filter(Boolean);
        const discoveryRefreshes = refreshes.filter((cwd) => !cwd.includes(`${path.sep}.lumpcode${path.sep}worktrees${path.sep}`));
        // feature/a into slot 1 and feature/b into slot 0; the third run found slot 1 current.
        expect(discoveryRefreshes).toHaveLength(2);
        for (const ctx of ['README', 'A', 'B']) {
            expect(remoteHasBranch({ remoteDir: project.remoteDir, branch: lumpBranchName(lumpName, ctx) })).toBe(true);
        }
    });

    it('POOL-S2 lump-plan, lump-status and context-status read the lump discovery branch while slot 0 holds another', async () => {
        const lumpName = 'relLump';
        const project = await createProject({
            localJson: { primaryBranch: 'main', primaryBranches: ['main', 'release'], maxDiscoveryWorktrees: 2 } as never,
            lumps: [{ name: lumpName, discoveryBranch: 'release', baseBranch: 'release' }],
        });
        await withClone(project, async (clone) => {
            git('switch -q -c release', clone);
            await fs.writeFile(path.join(clone, 'EXTRA.md'), '# only on release\n');
            git('add -A', clone);
            git('commit -q -m "release only"', clone);
            git('push -q origin release', clone);
        });

        const plan = await runE2eCli({ project, args: ['lump-plan', lumpName, '--contexts', '--json'] });
        expectCliOk(plan, 'lump-plan');
        expect((plan.json.data as { discoveryBranch?: string }).discoveryBranch).toBe('release');
        expect(contextNamesOf(plan)).toEqual(['EXTRA', 'README']);

        const finished = await runE2eCli({ project, args: ['context-status', lumpName, 'EXTRA', '--setToFinished', '--json'] });
        expectCliOk(finished, 'context-status --setToFinished');
        expect((finished.json.data as { item: { status: string } }).item.status).toBe('finished');
        expect(git('log -1 --format=%s release', project.remoteDir)).toBe(`LUMP: ${lumpName} - EXTRA`);

        const status = await runE2eCli({ project, args: ['lump-status', '--lumpName', lumpName, '--json'] });
        expectCliOk(status, 'lump-status');
        const statusByLump = (status.json.data as { statusByLump: Record<string, Record<string, { status: string }>> }).statusByLump;
        expect(statusByLump[lumpName]?.EXTRA?.status).toBe('finished');

        // The main worktree never left main: the reads ran in slot 1 at release.
        expect(git('symbolic-ref --short HEAD', project.projectRoot)).toBe('main');
        await expect(fs.access(path.join(project.projectRoot, 'EXTRA.md'))).rejects.toThrow();
        expect(git('symbolic-ref --short HEAD', path.join(project.projectRoot, '.lumpcode', 'discovery', '1'))).toBe('release');
    });

    it('POOL-S3 a change left in slot 0 is discarded by its next move', async () => {
        const lumpName = 'mainLump';
        const project = await createProject({ lumps: [{ name: lumpName }] });
        expectCliOk(await runE2eCli({ project, args: ['lump-plan', lumpName, '--contexts', '--json'] }), 'first lump-plan');
        await fs.writeFile(path.join(project.projectRoot, 'README.md'), 'local edit\n');
        await withClone(project, async (clone) => {
            await fs.writeFile(path.join(clone, 'NEXT.md'), '# next\n');
            git('add -A', clone);
            git('commit -q -m next', clone);
            git('push -q origin main', clone);
        });

        const plan = await runE2eCli({ project, args: ['lump-plan', lumpName, '--contexts', '--json'] });
        expectCliOk(plan, 'second lump-plan');
        expect(contextNamesOf(plan)).toEqual(['NEXT', 'README']);
        expect(await fs.readFile(path.join(project.projectRoot, 'README.md'), 'utf8')).toBe('# e2e\n');
        expect(git('rev-parse HEAD', project.projectRoot)).toBe(git('rev-parse main', project.remoteDir));
    });

    it('POOL-S4 a force-push on a discovery branch is followed', async () => {
        const lumpName = 'relLump';
        const project = await createProject({
            localJson: { primaryBranch: 'main', primaryBranches: ['main', 'release'], maxDiscoveryWorktrees: 2 } as never,
            lumps: [{ name: lumpName, discoveryBranch: 'release', baseBranch: 'release' }],
        });
        await withClone(project, async (clone) => {
            git('switch -q -c release', clone);
            await fs.writeFile(path.join(clone, 'OLD.md'), '# old\n');
            git('add -A', clone);
            git('commit -q -m old', clone);
            git('push -q origin release', clone);
        });
        const before = await runE2eCli({ project, args: ['lump-plan', lumpName, '--contexts', '--json'] });
        expectCliOk(before, 'lump-plan before');
        expect(contextNamesOf(before)).toEqual(['OLD', 'README']);

        await withClone(project, async (clone) => {
            git('switch -q -c release --track origin/release', clone);
            git('rm -q OLD.md', clone);
            await fs.writeFile(path.join(clone, 'NEW.md'), '# new\n');
            git('add -A', clone);
            git('commit -q --amend -m rewritten', clone);
            git('push -q -f origin release', clone);
        });
        const after = await runE2eCli({ project, args: ['lump-plan', lumpName, '--contexts', '--json'] });
        expectCliOk(after, 'lump-plan after');
        expect(contextNamesOf(after)).toEqual(['NEW', 'README']);
        expect(git('rev-parse HEAD', path.join(project.projectRoot, '.lumpcode', 'discovery', '1'))).toBe(git('rev-parse release', project.remoteDir));
    });
});
