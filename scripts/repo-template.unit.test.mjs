import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const templatePath = join(repoRoot, '.lumpcode/templates/main.ts');
const roots = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

function tempRoot(prefix) {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (rel.startsWith('..') || rel === '') {
        throw new Error(`refusing to use a path outside os.tmpdir(): ${root}`);
    }
    roots.push(root);
    return root;
}

async function loadTemplate() {
    const dir = tempRoot('lump-repo-template-bundle-');
    const outfile = join(dir, 'defineLump.mjs');
    await build({
        absWorkingDir: repoRoot,
        bundle: true,
        entryPoints: [templatePath],
        format: 'esm',
        packages: 'external',
        platform: 'node',
        target: 'node22',
        outfile,
    });
    return import(pathToFileURL(outfile).href);
}

const TEMPLATE_AGENT_VARIABLES = {
    model: 'claude-opus-5-5',
    extraArgs: ['--effort', 'medium'],
    agentPermissions: { permissionMode: 'bypassPermissions' },
};

describe('defineLump', () => {
    it('injects claude-code, Opus 5.5 at medium effort with bypassPermissions and GitHub PR opening, and no worktree preparation', async () => {
        const { defineLump } = await loadTemplate();
        const source = readFileSync(templatePath, 'utf8');
        expect(source).toContain("const COMMAND = 'claude-code'");
        expect(source).toContain("const MODEL = 'claude-opus-5-5'");
        expect(source).toContain("const EFFORT = 'medium'");
        expect(source).not.toContain('INSTALL_COMMAND');
        expect(source).not.toContain('copyEnvFiles');
        expect(source).not.toContain('npm ci');
        expect(source).toContain('const OPEN_PR = true');
        expect(source).toContain("openPrPostTeardown({ provider: 'github' })");

        const config = defineLump({ prompt: { promptTemplate: 'Hi.' } });
        expect(config.command).toBe('claude-code');
        expect(config.lumpVariables).toEqual(TEMPLATE_AGENT_VARIABLES);
        expect(config.steps).toBeUndefined();
        expect(config.postSetupWorkspaceFn).toBeUndefined();
        expect(config.postSetupWorkspaceCommand).toBeUndefined();
        expect(config.postTeardownWorkspaceFn).toEqual(expect.any(Function));
        await expect(config.postTeardownWorkspaceFn({
            baseBranch: 'dev',
            branchName: 'dev',
            contextList: [],
            workspacePath: repoRoot,
        })).resolves.toBeUndefined();
    });

    it('lets a caller replace command, model, and workspace hooks', async () => {
        const { defineLump } = await loadTemplate();
        const customSetup = () => undefined;
        const customTeardown = () => undefined;
        const withFns = defineLump({
            command: 'copilot',
            lumpVariables: { model: 'other', outputDetail: 'quiet' },
            postSetupWorkspaceFn: customSetup,
            postTeardownWorkspaceFn: customTeardown,
        });
        expect(withFns.command).toBe('copilot');
        expect(withFns.lumpVariables).toEqual({ model: 'other', outputDetail: 'quiet' });
        expect(withFns.postSetupWorkspaceFn).toBe(customSetup);
        expect(withFns.postTeardownWorkspaceFn).toBe(customTeardown);

        const partial = defineLump({ lumpVariables: { outputDetail: 'quiet' } });
        expect(partial.lumpVariables).toEqual({ ...TEMPLATE_AGENT_VARIABLES, outputDetail: 'quiet' });

        const otherAgent = defineLump({ command: 'copilot' });
        expect(otherAgent.lumpVariables).toEqual({});

        const withCommands = defineLump({
            postSetupWorkspaceCommand: 'npm ci',
            postTeardownWorkspaceCommand: 'echo done',
        });
        expect(withCommands.postSetupWorkspaceFn).toBeUndefined();
        expect(withCommands.postTeardownWorkspaceFn).toBeUndefined();
        expect(withCommands.postSetupWorkspaceCommand).toBe('npm ci');
        expect(withCommands.postTeardownWorkspaceCommand).toBe('echo done');
    });

});

describe('this repo on a worker (project.json and groups)', () => {
    const readJson = (relativePath) => JSON.parse(readFileSync(join(repoRoot, relativePath), 'utf8'));

    it('project.json prepares every worktree: envFiles copies the .env files, refreshCommand installs then builds', () => {
        const project = readJson('.lumpcode/project.json');
        expect(project.envFiles).toEqual(['.env', '.env.*', '**/.env']);
        expect(project.refreshCommand).toMatch(/^npm install && /);
        expect(project.refreshCommand).toContain('npm run build');
        expect(project.refreshCommand).not.toContain('npm ci');
    });

    it('.lumpcode/groups/main.json is a valid group and no daemon file is left', async () => {
        const groupConfigModule = join(repoRoot, 'packages/apps/cli/src/utils/groupConfig/main.ts');
        const dir = tempRoot('lump-repo-template-group-');
        const outfile = join(dir, 'groupConfig.mjs');
        await build({
            absWorkingDir: repoRoot,
            bundle: true,
            entryPoints: [groupConfigModule],
            format: 'esm',
            packages: 'external',
            platform: 'node',
            target: 'node22',
            outfile,
        });
        const { parseGroupConfigFile } = await import(pathToFileURL(outfile).href);
        const text = readFileSync(join(repoRoot, '.lumpcode/groups/main.json'), 'utf8');
        const parsed = parseGroupConfigFile({ path: '.lumpcode/groups/main.json', text });
        expect(parsed.success).toBe(true);
        expect(parsed.data.config).toMatchObject({ discoveryBranch: 'dev', include: ['backlog', 'bugfixes'] });
        expect(parsed.data.config.cron.expression).toBe('*/5 * * * *');
        expect(() => readFileSync(join(repoRoot, '.lumpcode/daemons/main.json'))).toThrow();
    });
});
