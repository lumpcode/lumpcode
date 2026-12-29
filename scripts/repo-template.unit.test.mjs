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

const TEMPLATE_AGENT = {
    command: 'claude-code',
    model: 'opus',
    extraArgs: ['--effort', 'medium'],
    options: { permissions: { permissionMode: 'bypassPermissions' } },
};

function finishInput(overrides = {}) {
    const logs = [];
    return {
        logs,
        input: {
            branch: undefined,
            contexts: [],
            prepareResult: undefined,
            failed: false,
            lumpVariables: {},
            projectRoot: repoRoot,
            workspacePath: repoRoot,
            log: (message) => logs.push(message),
            signal: new AbortController().signal,
            ...overrides,
        },
    };
}

function abortedSignal() {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
}

const PUSHED_BRANCH = { name: 'lump/backlog/item', baseBranch: 'dev' };

describe('defineLump', () => {
    it('injects claude-code, opus at medium effort with bypassPermissions, PR-opening finish, and default PR-comment followup', async () => {
        const { defineLump } = await loadTemplate();
        const source = readFileSync(templatePath, 'utf8');
        expect(source).toContain("const COMMAND = 'claude-code'");
        expect(source).toContain("const MODEL = 'opus'");
        expect(source).toContain("const EFFORT = 'medium'");
        expect(source).not.toContain('INSTALL_COMMAND');
        expect(source).not.toContain('copyEnvFiles');
        expect(source).not.toContain('npm ci');
        expect(source).toContain('const OPEN_PR = true');
        expect(source).toContain("provider: 'github'");
        expect(source).not.toContain('openPrPostTeardown');
        expect(source).not.toContain('postTeardownWorkspace');

        const config = defineLump({ prompt: { promptTemplate: 'Hi.' } });
        expect(config.agent).toEqual(TEMPLATE_AGENT);
        expect(config).not.toHaveProperty('command');
        expect(config).not.toHaveProperty('postTeardownWorkspaceFn');
        expect(config.followup).toEqual(expect.any(Function));
        expect(config.lumpVariables).toBeUndefined();
        expect(config.steps).toBeUndefined();
        expect(config.finish).toEqual(expect.any(Function));
    });

    it('default followup closes immediately when nothing was pushed or openPr did not succeed', async () => {
        const { defineLump } = await loadTemplate();
        const { followup } = defineLump({ prompt: { promptTemplate: 'Hi.' } });

        let closed = 0;
        const base = {
            contexts: [],
            workspacePath: repoRoot,
            projectRoot: repoRoot,
            lumpVariables: {},
            log() {},
            onClose() {},
            close: async () => {
                closed += 1;
            },
        };

        await followup({ ...base, branch: undefined, finishResult: undefined });
        await followup({ ...base, branch: PUSHED_BRANCH, finishResult: { succeeded: false, error: 'no gh' } });
        expect(closed).toBe(2);
    });

    it('skips openPr when nothing was pushed', async () => {
        const { defineLump } = await loadTemplate();
        const { finish } = defineLump({ prompt: { promptTemplate: 'Hi.' } });
        const { input, logs } = finishInput();
        await expect(finish(input)).resolves.toBeUndefined();
        expect(logs).toEqual([]);
    });

    it('calls openPr for the pushed branch and returns its result when the lump has no finish', async () => {
        const { defineLump } = await loadTemplate();
        const { finish } = defineLump({ prompt: { promptTemplate: 'Hi.' } });
        // An aborted signal stops openPr before it reaches `gh`.
        const { input, logs } = finishInput({ branch: PUSHED_BRANCH, signal: abortedSignal() });
        await expect(finish(input)).resolves.toEqual({ succeeded: false, error: 'openPr aborted' });
        expect(logs).toEqual(['openPr failed: openPr aborted']);
    });

    it("runs the lump's own finish first, keeps its result, and leaves its custom followup untouched", async () => {
        const { defineLump } = await loadTemplate();
        const calls = [];
        const followup = async () => undefined;
        const config = defineLump({
            prompt: { promptTemplate: 'Hi.' },
            finish: (input) => {
                calls.push(input.branch?.name);
                return { mine: true };
            },
            followup,
        });
        expect(config.followup).toBe(followup);

        const pushed = finishInput({ branch: PUSHED_BRANCH, signal: abortedSignal() });
        await expect(config.finish(pushed.input)).resolves.toEqual({ mine: true });
        expect(pushed.logs).toEqual(['openPr failed: openPr aborted']);

        const notPushed = finishInput();
        await expect(config.finish(notPushed.input)).resolves.toEqual({ mine: true });
        expect(calls).toEqual(['lump/backlog/item', undefined]);
        expect(notPushed.logs).toEqual([]);
    });

    it("still calls openPr when the lump's own finish throws, then rethrows", async () => {
        const { defineLump } = await loadTemplate();
        const { finish } = defineLump({
            prompt: { promptTemplate: 'Hi.' },
            finish: () => {
                throw new Error('lump finish broke');
            },
        });
        const { input, logs } = finishInput({ branch: PUSHED_BRANCH, signal: abortedSignal() });
        await expect(finish(input)).rejects.toThrow('lump finish broke');
        expect(logs).toEqual(['openPr failed: openPr aborted']);
    });

    it('lets a caller replace the agent and passes lumpVariables through untouched', async () => {
        const { defineLump } = await loadTemplate();
        const lumpVariables = { model: 'x', team: 'core' };
        const custom = defineLump({
            agent: { command: 'copilot', model: 'other' },
            lumpVariables,
        });
        expect(custom.agent).toEqual({ command: 'copilot', model: 'other' });
        expect(custom.lumpVariables).toBe(lumpVariables);

        const partial = defineLump({ agent: { model: 'other' } });
        expect(partial.agent).toEqual({ ...TEMPLATE_AGENT, model: 'other' });

        // options layer per top-level key, like resolveAgentCallSettings: a lump that only sets
        // outputDetail keeps the template's bypassPermissions.
        const quiet = defineLump({ agent: { options: { outputDetail: 'quiet' } } });
        expect(quiet.agent.options).toEqual({ ...TEMPLATE_AGENT.options, outputDetail: 'quiet' });
        const ownPermissions = defineLump({ agent: { options: { permissions: { permissionMode: 'plan' } } } });
        expect(ownPermissions.agent.options).toEqual({ permissions: { permissionMode: 'plan' } });
    });

    it('derives clean PR titles from pushed contexts commitMessage first lines', async () => {
        const { prTitleFromContexts } = await loadTemplate();
        expect(prTitleFromContexts([
            {
                context: { name: 'ctx-1', variables: {} },
                result: { succeeded: true, push: true, commitMessage: 'fix: handle empty queue\n\nExtra details' },
                pushed: true,
            },
        ])).toBe('fix: handle empty queue');

        expect(prTitleFromContexts([
            {
                context: { name: 'a', variables: {} },
                result: { succeeded: true, push: true, commitMessage: 'feat: first' },
                pushed: true,
            },
            {
                context: { name: 'b', variables: {} },
                result: { succeeded: true, push: false, commitMessage: 'feat: skipped' },
                pushed: false,
            },
            {
                context: { name: 'c', variables: {} },
                result: { succeeded: true, push: true, commitMessage: 'fix: second' },
                pushed: true,
            },
        ])).toBe('feat: first; fix: second');

        expect(prTitleFromContexts([
            {
                context: { name: 'a', variables: {} },
                result: { succeeded: true, push: true },
                pushed: true,
            },
        ])).toBeUndefined();
    });
});

describe('this repo on a worker (project.json and groups)', () => {
    const readJson = (relativePath) => JSON.parse(readFileSync(join(repoRoot, relativePath), 'utf8'));

    it('project.json prepares every worktree: envFiles copies the .env files, refreshCommand installs then builds', () => {
        const project = readJson('.lumpcode/project.json');
        expect(project.envFiles).toEqual(['.env', '.env.*', '**/.env']);
        expect(project.refreshCommand).toMatch(/^npm install && /);
        expect(project.refreshCommand).toContain('npm install --prefix .lumpcode');
        expect(project.refreshCommand).toContain('npm run build');
        expect(project.refreshCommand).not.toContain('npm ci');
    });

    it('.lumpcode/groups/main.json and background.json are valid groups and no daemon file is left', async () => {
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

        const mainText = readFileSync(join(repoRoot, '.lumpcode/groups/main.json'), 'utf8');
        const parsedMain = parseGroupConfigFile({ path: '.lumpcode/groups/main.json', text: mainText });
        expect(parsedMain.success).toBe(true);
        expect(parsedMain.data.config).toMatchObject({
            discoveryBranch: 'dev',
            include: ['backlog', 'bugfixes', 'abstractionImplementer', 'prOrchestrator'],
        });
        expect(parsedMain.data.config.cron.expression).toBe('*/5 * * * *');

        const bgText = readFileSync(join(repoRoot, '.lumpcode/groups/background.json'), 'utf8');
        const parsedBg = parseGroupConfigFile({ path: '.lumpcode/groups/background.json', text: bgText });
        expect(parsedBg.success).toBe(true);
        expect(parsedBg.data.config).toMatchObject({
            discoveryBranch: 'dev',
            include: ['bugHunter', 'polisher', 'trimmer', 'writer', 'abstractionFinder'],
        });
        expect(parsedBg.data.config.cron.expression).toBe('*/5 * * * *');

        expect(() => readFileSync(join(repoRoot, '.lumpcode/daemons/main.json'))).toThrow();
    });
});
