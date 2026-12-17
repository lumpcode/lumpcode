import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { noopLogger } from '../utils/noopLogger';
import { copyEnvFiles } from '../utils/copyEnvFiles';
import { runRefreshCommand } from '../utils/runRefreshCommand';
import { expectCliOk, runE2eCli, type E2eProject } from './harness';

/**
 * Goal 7 of `migration-and-docs`: this repo's lumps load on a worker with no template preparation.
 * A fresh execution worktree of this repo, prepared with only `project.json` `envFiles` and
 * `refreshCommand` (as an executor does before loading the config), loads every lump with
 * `lump-plan`. Opt-in: `npm install && npm run build` in a fresh worktree takes minutes.
 */
const enabled = process.env.LUMPCODE_E2E_REPO_SELF === '1';
const REFRESH_TIMEOUT_MS = 20 * 60_000;

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(fileURLToPath(import.meta.url)), encoding: 'utf8' }).trim();

describe.skipIf(!enabled)('E2E this repo on a worker (LUMPCODE_E2E_REPO_SELF=1)', () => {
    let tmp: string;
    let worktree: string;
    let lumpNames: string[];

    beforeAll(async () => {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-repo-self-'));
        worktree = path.join(tmp, 'execution-worktree');
        execFileSync('git', ['worktree', 'add', '--detach', worktree, 'HEAD'], { cwd: repoRoot, stdio: 'pipe' });

        const project = JSON.parse(await fs.readFile(path.join(worktree, '.lumpcode', 'project.json'), 'utf8')) as { envFiles?: string[]; refreshCommand?: string };
        expect(project.envFiles?.length).toBeGreaterThan(0);
        expect(project.refreshCommand).toMatch(/^npm install/);

        const copied = await copyEnvFiles({ sourceRoot: repoRoot, targetRoot: worktree, patterns: project.envFiles!, logger: noopLogger });
        expect(copied.success).toBe(true);
        const refreshed = await runRefreshCommand({ cwd: worktree, command: project.refreshCommand!, projectRoot: repoRoot, logger: noopLogger, timeoutMs: REFRESH_TIMEOUT_MS });
        if (!refreshed.success) throw new Error(refreshed.data);

        // The worktree has no local.json (ignored): a shared one reads the prepared tree in place.
        await fs.writeFile(path.join(worktree, '.lumpcode', 'local.json'), `${JSON.stringify({ mode: 'shared', primaryBranch: 'dev' })}\n`);
        lumpNames = (await fs.readdir(path.join(worktree, '.lumpcode', 'lumps'), { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    }, REFRESH_TIMEOUT_MS + 60_000);

    afterAll(async () => {
        if (worktree) execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: repoRoot, stdio: 'pipe' });
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    });

    it('loads every lump of .lumpcode/lumps with lump-plan, with no postSetupWorkspace preparation', async () => {
        expect(lumpNames.length).toBeGreaterThan(0);
        const homeDir = path.join(tmp, 'home');
        await fs.mkdir(homeDir, { recursive: true });
        const project: E2eProject = { projectRoot: worktree, remoteDir: repoRoot, homeDir, globalConfigFolderPath: path.join(homeDir, '.lumpcode'), projectName: 'lumpcode' };
        for (const lumpName of lumpNames) {
            const plan = await runE2eCli({ project, args: ['lump-plan', lumpName, '--json'], timeoutMs: 120_000 });
            expectCliOk(plan, `lump-plan ${lumpName}`);
            expect(plan.json.data).toMatchObject({ lumpName, valid: true });
        }
    }, 30 * 60_000);
});
