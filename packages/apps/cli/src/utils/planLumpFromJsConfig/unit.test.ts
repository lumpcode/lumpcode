import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { createLumpWorkBranch, LUMP_PLAN_UTIL_CONFIG_TS } from '../../testing';
import { seedGlobalConfigFixture } from '../jsConfigToRunLumpInput/testing/testHelpers';
import { planLumpFromJsConfig } from './main';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { writeJsonFile } from '../writeJsonFile';

const LUMP_CONFIG_JS = `export default {
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`;

const TWO_CONTEXT_CONFIG_JS = `export default {
  contexts: [
    { name: 'ctx-a', variables: { FILE: 'a.ts' } },
    { name: 'ctx-b', variables: { FILE: 'b.ts' } },
  ],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`;

describe('planLumpFromJsConfig', () => {
    let projectRoot: string;
    let remoteDir: string;
    let localConfigFolderPath: string;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-plan-util-'));
        remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-plan-util-remote-'));
        localConfigFolderPath = path.join(projectRoot, '.lumpcode');
        globalConfigFolderPath = await seedGlobalConfigFixture();
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps', 'preview-lump'), { recursive: true });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode: 'dedicated', primaryBranch: 'main' } });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'preview-project' } });

        initBareRemoteAndCheckout({ projectRoot, remoteDir });

        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
            LUMP_CONFIG_JS,
            'utf-8',
        );
    });

    afterEach(async () => {
        await fs.rm(projectRoot, { recursive: true, force: true });
        await fs.rm(remoteDir, { recursive: true, force: true });
    });

    it('validate depth returns valid without contexts', async () => {
        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'validate',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.valid).toBe(true);
        expect(result.data.contexts).toBeUndefined();
    });

    it('contexts depth lists resolved contexts', async () => {
        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'contexts',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.contexts?.map((c) => c.name)).toEqual(['ctx1']);
    });

    describe('plan batch from remote todo', () => {
        async function writeTwoContexts() {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                TWO_CONTEXT_CONFIG_JS,
                'utf-8',
            );
        }

        function markFinishedOnOrigin(contextName: string) {
            execGit(`commit --allow-empty -m "LUMP: preview-lump - ${contextName}"`, projectRoot);
            execGit('push origin main', projectRoot);
        }

        it('plan depth without todoOnly batches the next remote todo context', async () => {
            await writeTwoContexts();
            markFinishedOnOrigin('ctx-a');

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['ctx-a', 'ctx-b']);
            expect(result.data.todoContextNames).toEqual(['ctx-b']);
            expect(result.data.plan?.contextNames).toEqual(['ctx-b']);
            expect(result.data.plan?.branchName).toBe('lump/preview-lump/ctx-b');
        });

        it('plan depth refreshes the tracking refs before reading statuses (refreshRemoteTrackingRefs)', async () => {
            await writeTwoContexts();
            const before = execGit('rev-parse origin/main', projectRoot);
            markFinishedOnOrigin('ctx-a');
            // The push moved origin/main; put it back so only a refresh can see the marker.
            execGit(`update-ref refs/remotes/origin/main ${before}`, projectRoot);

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.todoContextNames).toEqual(['ctx-b']);
            expect(execGit('rev-parse origin/main', projectRoot)).toBe(execGit('rev-parse main', remoteDir));
        });

        it('a multi-context plan shows the placeholder branch lump/<lump>/<8 characters>, and no workspaceStrategy', async () => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                TWO_CONTEXT_CONFIG_JS.replace('agent:', 'numberOfContextsPerBranch: 2,\n  agent:'),
                'utf-8',
            );

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.plan?.contextNames).toEqual(['ctx-a', 'ctx-b']);
            expect(result.data.plan?.branchName).toMatch(/^lump\/preview-lump\/[a-z0-9]{8}$/);
            expect(result.data).not.toHaveProperty('workspaceStrategy');
        });

        it('plan depth returns an empty batch when every context is finished', async () => {
            await writeTwoContexts();
            markFinishedOnOrigin('ctx-a');
            markFinishedOnOrigin('ctx-b');

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['ctx-a', 'ctx-b']);
            expect(result.data.plan).toEqual({
                contextNames: [],
                branchName: '',
            });
        });

        it('plan depth with a finished contextName returns an empty batch', async () => {
            await writeTwoContexts();
            markFinishedOnOrigin('ctx-a');

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
                contextName: 'ctx-a',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['ctx-a']);
            expect(result.data.plan).toEqual({
                contextNames: [],
                branchName: '',
            });
        });

        it('contexts depth without todoOnly still lists a finished context', async () => {
            await writeTwoContexts();
            markFinishedOnOrigin('ctx-a');

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'contexts',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['ctx-a', 'ctx-b']);
            expect(result.data.todoContextNames).toBeUndefined();
        });
    });

    it('plan depth omits gitCommandsByContext and gitPushCommand', async () => {
        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'plan',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.plan).toBeDefined();
        expect(result.data.plan).not.toHaveProperty('gitCommandsByContext');
        expect(result.data.plan).not.toHaveProperty('gitPushCommand');
        expect(result.data.plan?.branchName).toBeTruthy();
        expect(result.data.plan?.contextNames).toEqual(['ctx1']);
    });

    it('fails with a --contexts hint when contextName is not in the context list', async () => {
        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'contexts',
            contextName: 'missing',
        });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data).toBe(
            'Context "missing" is not in the context list of lump "preview-lump". Run lumpcode lump-plan preview-lump --contexts to list context names.',
        );
    });

    it('fails with a --todoOnly hint when todoOnly filters out an existing contextName', async () => {
        execGit('commit --allow-empty -m "LUMP: preview-lump - ctx1"', projectRoot);
        execGit('push origin main', projectRoot);

        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'contexts',
            todoOnly: true,
            contextName: 'ctx1',
        });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data).toBe(
            'Context "ctx1" of lump "preview-lump" is not toDo (it is branchPushed, finished, or waiting on dependsOnContexts). Drop --todoOnly to preview it anyway.',
        );
    });

    it('P1 validate depth succeeds with config.ts', async () => {
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.ts'),
            LUMP_PLAN_UTIL_CONFIG_TS,
            'utf-8',
        );
        await fs.rm(path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'));

        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'validate',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.valid).toBe(true);
    });

    it('P2 contexts depth lists contexts from a TS contexts module', async () => {
        const lumpDir = path.join(localConfigFolderPath, 'lumps', 'preview-lump');
        await fs.writeFile(
            path.join(lumpDir, 'contexts.ts'),
            `export default function contexts() {
  return [{ name: 'from-ts-file', variables: { FILE: 'ctx.ts' } }];
}`,
            'utf-8',
        );
        await fs.writeFile(
            path.join(lumpDir, 'config.ts'),
            `import contexts from './contexts.ts';

export default {
  contexts,
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};`,
            'utf-8',
        );
        await fs.rm(path.join(lumpDir, 'config.js'));

        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'contexts',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.contexts?.map((c) => c.name)).toEqual(['from-ts-file']);
    });

    it('fails with allowlist message when discoveryBranch is unlisted (dedicated)', async () => {
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'local.json'),
            data: {
                mode: 'dedicated',
                primaryBranch: 'main',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
        });
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
            `export default {
  discoveryBranch: 'ver/0.0.7',
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};`,
            'utf-8',
        );

        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'validate',
        });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data).toMatch(/primaryBranch|primaryBranches|ver\/0\.0\.7/i);
    });

    it('succeeds plan preview when discoveryBranch is listed (no pre-flight)', async () => {
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'local.json'),
            data: {
                mode: 'dedicated',
                primaryBranch: 'main',
                primaryBranches: ['main', 'ver/0.0.9'],
            },
        });
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
            `export default {
  discoveryBranch: 'ver/0.0.9',
  baseBranch: 'ver/0.0.9',
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};`,
            'utf-8',
        );

        const branchBefore = execSync('git rev-parse --abbrev-ref HEAD', {
            cwd: projectRoot,
            encoding: 'utf-8',
        }).trim();

        const result = await planLumpFromJsConfig({
            lumpName: 'preview-lump',
            localConfigFolderPath,
            globalConfigFolderPath,
            projectRoot,
            depth: 'contexts',
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const branchAfter = execSync('git rev-parse --abbrev-ref HEAD', {
            cwd: projectRoot,
            encoding: 'utf-8',
        }).trim();
        expect(branchAfter).toBe(branchBefore);
    });

    /**
     * clean-local-project-json-config W2 / C4 — skipped until plan path applies lump defaults.
     */
    describe('plan lump defaults (clean-local-project-json-config W2/C4)', () => {
        // agent-config: unskip in the impl stage.
        it.skip('W2: plan inherits agent.command from project via applyLumpConfigDefaults', async () => {
            const { applyLumpConfigDefaults } = await import('../applyLumpConfigDefaults');
            const applySpy = vi.spyOn(
                await import('../applyLumpConfigDefaults'),
                'applyLumpConfigDefaults',
            );

            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: {
                    projectName: 'preview-project',
                    command: 'cursor',
                },
            });
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`,
                'utf-8',
            );

            try {
                const result = await planLumpFromJsConfig({
                    lumpName: 'preview-lump',
                    localConfigFolderPath,
                    globalConfigFolderPath,
                    projectRoot,
                    depth: 'validate',
                });
                expect(result.success).toBe(true);
                expect(applySpy).toHaveBeenCalled();
                const call = applySpy.mock.calls[0]?.[0];
                expect(call?.resolved.command).toBe('cursor');
                const overlaid = applyLumpConfigDefaults(call!) as { agent?: { command?: unknown } };
                expect(overlaid.agent?.command).toBe('cursor');
                expect(result.success && result.data.agent).toEqual({ command: 'cursor' });
            } finally {
                applySpy.mockRestore();
            }
        });

        it('C4: plan reports tooManyOpenBranches when cap inherited from project', async () => {
            createLumpWorkBranch({ projectRoot, lumpName: 'preview-lump', contextName: 'ctx-a' });
            createLumpWorkBranch({ projectRoot, lumpName: 'preview-lump', contextName: 'ctx-b' });

            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: {
                    projectName: 'preview-project',
                    maximumNumberOfConcurrentBranches: 2,
                },
            });

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.plan?.skipped).toMatchObject({
                reason: 'tooManyOpenBranches',
                maximumNumberOfConcurrentBranches: 2,
            });
        });

        it('plan depth returns a plan when the only lump branch on origin is already merged', async () => {
            const branch = 'lump/preview-lump/ctx-a';
            execGit('checkout main', projectRoot);
            execGit(`checkout -b ${branch}`, projectRoot);
            execGit('commit --allow-empty -m "lump work"', projectRoot);
            execGit(`push origin ${branch}`, projectRoot);
            execGit('checkout main', projectRoot);
            execGit(`merge --no-ff ${branch} -m "merge"`, projectRoot);
            execGit('push origin main', projectRoot);
            execGit('fetch origin main', projectRoot);

            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: {
                    projectName: 'preview-project',
                    maximumNumberOfConcurrentBranches: 1,
                },
            });

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.plan?.skipped).toBeUndefined();
            expect(result.data.plan?.branchName).toBeTruthy();
            expect(result.data.plan?.contextNames).toEqual(['ctx1']);
        });
    });

    describe('shared mode open-branch cap', () => {
        it('plan depth does not skip for tooManyOpenBranches in shared mode', async () => {
            createLumpWorkBranch({ projectRoot, lumpName: 'preview-lump', contextName: 'ctx-a' });

            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'shared', primaryBranch: 'main' },
            });
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {
  maximumNumberOfConcurrentBranches: 1,
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`,
                'utf-8',
            );

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.mode).toBe('shared');
            expect(result.data.plan?.skipped).toBeUndefined();
            expect(result.data.plan?.contextNames).toEqual(['ctx1']);
            expect(result.data.plan?.branchName).toBe('main');
        });
    });

    describe('plan skips post workspace hooks', () => {
        it('does not invoke postTeardownWorkspaceFn', async () => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  postTeardownWorkspaceFn: () => {
    throw new Error('plan must not invoke postTeardownWorkspaceFn');
  },
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`,
                'utf-8',
            );

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'plan',
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.plan?.setupWorkspaceCommand).toBeTruthy();
        });

        it('fails a lump with postSetupWorkspaceCommand, naming once', async () => {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {
  contexts: [{ name: 'ctx1', variables: {} }],
  postSetupWorkspaceCommand: 'npm i',
  async workflow() {},
};
`,
                'utf-8',
            );

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'validate',
            });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toContain('postSetupWorkspaceCommand (call once(() => prepare()) at the start of workflow');
        });
    });

    describe('shared mode discoveryBranch override', () => {
        it('binds --discoveryBranch into contexts when honor is enabled', async () => {
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'shared', primaryBranch: 'main' },
            });
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {
  discoveryBranches: ['main', 'feature/*'],
  contexts: ({ discoveryBranch }) => [
    { name: \`branch-\${discoveryBranch.replace('/', '-')}\`, variables: {} },
  ],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`,
                'utf-8',
            );

            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'contexts',
                discoveryBranchOpt: 'feature/a',
            });

            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.discoveryBranch).toBe('feature/a');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['branch-feature-a']);
        });
    });

    // contexts: unskip in the impl stage.
    describe('contexts field', () => {
        async function writeConfig(body: string) {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `export default {\n${body}\n  async workflow() {\n    return { message: 'ok' };\n  },\n};\n`,
                'utf-8',
            );
        }

        function plan(depth: 'contexts' | 'plan') {
            return planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth,
            });
        }

        /** A corrupt index: `git ls-files` (the files() scan) fails, branches and markers still read. */
        async function breakFileScan() {
            await fs.writeFile(path.join(projectRoot, '.git', 'index'), 'not an index');
        }

        it('plans a lump with only contexts and workflow', async () => {
            await writeConfig(`  contexts: [{ name: 'only', variables: { FILE: 'a.ts' } }],`);
            const result = await plan('plan');
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts).toEqual([{ name: 'only', variables: { FILE: 'a.ts' } }]);
            expect(result.data.plan?.contextNames).toEqual(['only']);
        });

        it('plans a contexts function that skips files() with no scan', async () => {
            await writeConfig(`  contexts: async () => [{ name: 'no-scan', variables: {} }],`);
            await breakFileScan();
            const result = await plan('contexts');
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts?.map((c) => c.name)).toEqual(['no-scan']);
        });

        it('fails a contexts function that calls files() when the scan fails', async () => {
            await writeConfig(`  contexts: async ({ files }) => (await files()).map(() => ({ name: 'x', variables: {} })),`);
            await breakFileScan();
            const result = await plan('contexts');
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toContain('Failed to get code base paths');
        });

        it('shows nested JSON variables in the plan output', async () => {
            const variables = { FILE: 'a.ts', meta: { owner: null, tags: ['x', 'y'], depth: 2, nested: { ok: true } } };
            await writeConfig(`  contexts: [{ name: 'nested', variables: ${JSON.stringify(variables)} }],`);
            const result = await plan('contexts');
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.contexts).toEqual([{ name: 'nested', variables }]);
        });

        it('fails a Date variable, naming the context', async () => {
            await writeConfig(`  contexts: () => [{ name: 'dated', variables: { when: new Date(0) } }],`);
            const result = await plan('contexts');
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toContain('Context "dated": variables.when is not a JSON value');
        });

        it('runs the author function once per plan, though the plan sources contexts and todo contexts', async () => {
            const counter = path.join(projectRoot, 'calls.log');
            await writeConfig(`  contexts: async () => {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(${JSON.stringify(counter)}, 'x');
    return [{ name: 'counted', variables: {} }];
  },`);
            const result = await plan('plan');
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.todoContextNames).toEqual(['counted']);
            expect(await fs.readFile(counter, 'utf-8')).toBe('x');
        });
    });

    // agent-config: unskip in the impl stage.
    describe.skip('plan.agent (agent-config)', () => {
        async function writeLump(agentSource: string, header = ''): Promise<void> {
            await fs.writeFile(
                path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'config.js'),
                `${header}export default {
  contexts: [{ name: 'ctx1', variables: { FILE: 'a.ts' } }],
  ${agentSource}
  async workflow({ agent }) {
    await agent.prompt('preview prompt');
  },
};
`,
                'utf-8',
            );
        }

        async function planAgent(): Promise<unknown> {
            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'validate',
            });
            expect(result.success, result.success ? '' : result.data).toBe(true);
            if (!result.success) throw new Error('unreachable');
            return result.data.agent;
        }

        it('copies the lump\'s agent { command, model }', async () => {
            await writeLump(`agent: { command: 'cursor', model: 'm' },`);
            expect(await planAgent()).toEqual({ command: 'cursor', model: 'm' });
        });

        it('takes the command from project.json and the model from the lump', async () => {
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'preview-project', command: 'cursor' },
            });
            await writeLump(`agent: { model: 'm' },`);
            expect(await planAgent()).toEqual({ command: 'cursor', model: 'm' });
        });

        it('takes local.json over project.json', async () => {
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'preview-project', command: 'cursor' },
            });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'dedicated', primaryBranch: 'main', command: 'copilot' },
            });
            await writeLump('');
            expect(await planAgent()).toEqual({ command: 'copilot' });
        });

        it('shows an imported module as module: true, with no command', async () => {
            const agentsDir = path.join(localConfigFolderPath, 'lumps', 'preview-lump', 'agents');
            await fs.mkdir(agentsDir, { recursive: true });
            await fs.writeFile(
                path.join(agentsDir, 'my-agent.js'),
                `export const command = () => ({ executable: 'my-agent', args: [] });\n`,
                'utf-8',
            );
            await writeLump(
                `agent: { command: myAgent, model: 'm' },`,
                `import * as myAgent from './agents/my-agent.js';\n`,
            );
            expect(await planAgent()).toEqual({ module: true, model: 'm' });
        });

        it('copies options and extraArgs as JSON', async () => {
            await writeLump(`agent: {
    command: 'cursor',
    extraArgs: ['--effort', 'high'],
    options: { permissions: { cursorConfigDir: '.lumpcode/cursor' }, outputDetail: 'quiet' },
  },`);
            const agent = await planAgent();
            expect(agent).toEqual({
                command: 'cursor',
                extraArgs: ['--effort', 'high'],
                options: { permissions: { cursorConfigDir: '.lumpcode/cursor' }, outputDetail: 'quiet' },
            });
            expect(JSON.parse(JSON.stringify(agent))).toEqual(agent);
        });

        it('has no agent when no layer sets one', async () => {
            await writeLump('');
            const result = await planLumpFromJsConfig({
                lumpName: 'preview-lump',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectRoot,
                depth: 'validate',
            });
            if (!result.success) throw new Error(result.data);
            expect(Object.keys(result.data)).not.toContain('agent');
        });
    });
});
