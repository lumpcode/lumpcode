import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import type { Step } from '@lumpcode/core';

import { command, DEFAULT_STUB_COMMAND, JSON_CONFIG_DEPRECATED } from './main';
import { command as lumpPlanCommand } from '../lump-plan/main';
import { initLocalGitRepo } from '../../utils/initLocalGitRepo';
import { getJsConfigFromLumpName } from '../../utils/getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../../utils/jsConfigToRunLumpInput';
import { listBundledPresetCommandNames } from '../../utils/ensurePresetCommandsInstalled';
import type { LumpJsConfig } from '../../types';
import { CLI_VERSION, createFakeLumpcodeLibrary, withLumpcodeLibraryDir } from '../../testing/authoringLibraryFixtures';

const bundlePresetsDir = path.resolve(__dirname, '../../presets/commands');

async function shippedPresetTags(): Promise<string[]> {
    const names = await listBundledPresetCommandNames(bundlePresetsDir);
    return names.map((name) => path.basename(name, '.js'));
}

function stubCommandTag(config: LumpJsConfig): string {
    if (config.workflow !== undefined) {
        if (typeof config.command !== 'string') throw new Error('workflow stub has no command tag');
        return config.command;
    }
    return commandTagFromPrompt(config.prompt);
}

function commandTagFromPrompt(prompt: LumpJsConfig['prompt']): string {
    if (prompt == null || typeof prompt === 'string' || typeof prompt === 'function') {
        throw new Error('stub prompt has no command tag');
    }
    if (typeof prompt.command !== 'string') {
        throw new Error('stub command is not a tag');
    }
    return prompt.command;
}

describe('lump-create command', () => {
    let projectRoot: string;

    beforeEach(async () => {
        projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-'));
        initLocalGitRepo({ cwd: projectRoot });
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
    });

    afterEach(async () => {
        await fs.rm(projectRoot, { recursive: true, force: true });
    });

    function makeHandler() {
        return command.handlerMaker({ projectRoot });
    }

    it('creates a config.ts workflow stub by default', async () => {
        const handle = makeHandler();
        const result = await handle({
            options: {},
            arguments: { lumpName: 'add-tests' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const configPath = path.join(projectRoot, '.lumpcode', 'lumps', 'add-tests', 'config.ts');
        const raw = await fs.readFile(configPath, 'utf-8');
        expect(raw).toContain(`command: "${DEFAULT_STUB_COMMAND}",`);
        expect(raw).toContain('async workflow({ context, agent })');
        expect(raw).toContain('await agent.prompt(`Improve the code at @${context.variables.FILE}.`);');
        expect(raw).toContain('} satisfies LumpJsConfig;');
        expect(raw).not.toMatch(/\bprompt:|\bbaseBranch\b/);
        expect(result.data.data!.configFormat).toBe('ts');
        expect(result.data.data!.configPath).toBe(path.join('.lumpcode', 'lumps', 'add-tests', 'config.ts'));
        expect(result.data.messages).not.toContain(JSON_CONFIG_DEPRECATED);
    });

    it('still writes config.json with --config json and says JSON is deprecated', async () => {
        const handle = makeHandler();
        const result = await handle({
            options: { config: 'json' },
            arguments: { lumpName: 'legacy' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const configPath = path.join(projectRoot, '.lumpcode', 'lumps', 'legacy', 'config.json');
        const parsed = JSON.parse(await fs.readFile(configPath, 'utf-8')) as { prompt?: unknown };
        expect(parsed.prompt).toBeDefined();
        expect(result.data.data!.configFormat).toBe('json');
        expect(result.data.messages).toContain(JSON_CONFIG_DEPRECATED);
    });

    it('leaves command out of the stub when the project sets a default command', async () => {
        await fs.writeFile(
            path.join(projectRoot, '.lumpcode', 'project.json'),
            `${JSON.stringify({ projectName: 'p', command: 'claude-code' })}\n`,
        );
        await fs.writeFile(path.join(projectRoot, '.lumpcode', 'local.json'), `${JSON.stringify({ mode: 'shared' })}\n`);

        const result = await makeHandler()({ options: {}, arguments: { lumpName: 'inherit' } });
        expect(result.success).toBe(true);
        const raw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'lumps', 'inherit', 'config.ts'), 'utf-8');
        expect(raw).not.toMatch(/\bcommand:/);
        expect(raw).toContain('async workflow');
    });

    it('scaffolds a config.ts that lump-plan accepts as a workflow with no warning', async () => {
        await fs.writeFile(path.join(projectRoot, '.lumpcode', 'project.json'), `${JSON.stringify({ projectName: 'p' })}\n`);
        await fs.writeFile(
            path.join(projectRoot, '.lumpcode', 'local.json'),
            `${JSON.stringify({ mode: 'shared', primaryBranch: 'main' })}\n`,
        );
        const created = await makeHandler()({ options: {}, arguments: { lumpName: 'planned' } });
        expect(created.success).toBe(true);

        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-plan-'));
        try {
            const plan = await lumpPlanCommand.handlerMaker({
                projectRoot,
                localConfigFolderPath: path.join(projectRoot, '.lumpcode'),
                globalConfigFolderPath,
            })({ options: { json: true }, arguments: { lumpName: 'planned' } });
            expect(plan.success, plan.success ? '' : plan.data.messages.join('\n')).toBe(true);
            if (!plan.success) throw new Error('unreachable');
            expect(plan.data.data).toMatchObject({ valid: true, run: 'workflow' });
            expect((plan.data.data as { warnings?: string[] }).warnings).toBeUndefined();
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('creates config.js when --config js', async () => {
        const handle = makeHandler();
        const result = await handle({
            options: { config: 'js' },
            arguments: { lumpName: 'fix-imports' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const configPath = path.join(projectRoot, '.lumpcode', 'lumps', 'fix-imports', 'config.js');
        const raw = await fs.readFile(configPath, 'utf-8');
        expect(raw).toContain('export default {');
        expect(raw).toContain('async workflow({ context, agent })');
        expect(raw).not.toMatch(/import|satisfies/);
        expect(result.data.data!.configFormat).toBe('js');
    });

    it('creates config.ts when --config ts', async () => {
        const handle = makeHandler();
        const result = await handle({
            options: { config: 'ts' },
            arguments: { lumpName: 'typed-lump' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');

        const configPath = path.join(projectRoot, '.lumpcode', 'lumps', 'typed-lump', 'config.ts');
        const raw = await fs.readFile(configPath, 'utf-8');
        expect(raw).toContain('export default');
        expect(raw).toContain('} satisfies LumpJsConfig;');
        expect(result.data.data!.configFormat).toBe('ts');
        expect(result.data.data!.configPath).toBe(path.join('.lumpcode', 'lumps', 'typed-lump', 'config.ts'));
    });

    it('fails when lump config already exists', async () => {
        const lumpDir = path.join(projectRoot, '.lumpcode', 'lumps', 'dup');
        await fs.mkdir(lumpDir, { recursive: true });
        await fs.writeFile(path.join(lumpDir, 'config.json'), '{}\n', 'utf-8');

        const handle = makeHandler();
        const result = await handle({
            options: {},
            arguments: { lumpName: 'dup' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('already has a config');
    });

    it('fails when config.ts already exists', async () => {
        const lumpDir = path.join(projectRoot, '.lumpcode', 'lumps', 'dup-ts');
        await fs.mkdir(lumpDir, { recursive: true });
        await fs.writeFile(path.join(lumpDir, 'config.ts'), 'export default {};\n', 'utf-8');

        const handle = makeHandler();
        const result = await handle({
            options: { config: 'ts' },
            arguments: { lumpName: 'dup-ts' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('already has a config');
    });

    it('fails when not a Lumpcode project root', async () => {
        const nonProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-noproject-'));
        try {
            const handle = command.handlerMaker({ projectRoot: nonProjectDir });
            const result = await handle({
                options: {},
                arguments: { lumpName: 'x' },
            });

            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
        } finally {
            await fs.rm(nonProjectDir, { recursive: true, force: true });
        }
    });

    it('fails on invalid lump name', async () => {
        const handle = makeHandler();
        const result = await handle({
            options: {},
            arguments: { lumpName: 'bad/name' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('path separators');
    });

    it('names a shipped preset command tag in every stub format', async () => {
        const tags = await shippedPresetTags();
        expect(tags.length).toBeGreaterThan(0);

        const formats = [
            { config: 'json' as const, lumpName: 'stub-json' },
            { config: 'js' as const, lumpName: 'stub-js' },
            { config: undefined, lumpName: 'stub-ts' },
        ];

        const handle = makeHandler();
        const localConfigFolderPath = path.join(projectRoot, '.lumpcode');

        for (const format of formats) {
            const result = await handle({
                options: format.config ? { config: format.config } : {},
                arguments: { lumpName: format.lumpName },
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error('unreachable');

            const loaded = await getJsConfigFromLumpName({
                lumpName: format.lumpName,
                localConfigFolderPath,
            });
            expect(loaded.success).toBe(true);
            if (!loaded.success) throw new Error(loaded.data);

            expect(tags).toContain(stubCommandTag(loaded.data));
        }
    });

    it('loads the json stub command module', async () => {
        const handle = makeHandler();
        const created = await handle({
            options: { config: 'json' },
            arguments: { lumpName: 'comps' },
        });
        expect(created.success).toBe(true);
        if (!created.success) throw new Error('unreachable');

        const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
        const loaded = await getJsConfigFromLumpName({
            lumpName: 'comps',
            localConfigFolderPath,
        });
        expect(loaded.success).toBe(true);
        if (!loaded.success) throw new Error(loaded.data);

        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-presets-'));
        try {
            const resolved = await jsConfigToRunLumpInput({
                config: loaded.data,
                lumpName: 'comps',
                localConfigFolderPath,
                globalConfigFolderPath,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
            });
            expect(resolved.success).toBe(true);
            if (!resolved.success) throw new Error(resolved.data);

            const step = resolved.data.steps[0] as Step;
            expect(typeof step.commandFn).toBe('function');
            expect(step.commandFn.commandName).toBe(commandTagFromPrompt(loaded.data.prompt));
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });
});

describe.skip('lump-create command — authoring packages (cli-bundled-authoring-packages)', () => {
    let root: string;
    let projectRoot: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-authoring-'));
        projectRoot = path.join(root, 'project');
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
        initLocalGitRepo({ cwd: projectRoot });
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    function create(lumpName: string, options: { config?: 'ts' | 'js' | 'json' } = {}) {
        return command.handlerMaker({ projectRoot })({ options, arguments: { lumpName } });
    }

    it('LC1 the TypeScript stub imports its type from lumpcode, not @lumpcode/cli-utils', async () => {
        const result = await create('add-tests');
        expect(result.success).toBe(true);

        const raw = await fs.readFile(path.join(projectRoot, '.lumpcode', 'lumps', 'add-tests', 'config.ts'), 'utf-8');
        expect(raw).toContain("import type { LumpJsConfig } from 'lumpcode';");
        expect(raw).not.toContain('@lumpcode/cli-utils');
        expect(raw).toContain('} satisfies LumpJsConfig;');
    });

    it('LC2 writes .lumpcode/tsconfig.json when missing and never modifies an existing one', async () => {
        const tsconfigPath = path.join(projectRoot, '.lumpcode', 'tsconfig.json');
        expect((await create('first')).success).toBe(true);
        const tsconfig = JSON.parse(await fs.readFile(tsconfigPath, 'utf-8')) as {
            compilerOptions: { paths?: Record<string, string[]> };
        };
        expect(tsconfig.compilerOptions.paths?.lumpcode).toEqual(['../node_modules/lumpcode', './.types/lumpcode']);

        const custom = '{ "compilerOptions": { "strict": false } }\n';
        await fs.writeFile(tsconfigPath, custom, 'utf-8');
        expect((await create('second')).success).toBe(true);
        expect(await fs.readFile(tsconfigPath, 'utf-8')).toBe(custom);
    });

    it('LC3 writes .lumpcode/.types/ from LUMPCODE_LIBRARY_DIR', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expect((await create('typed')).success).toBe(true);
        });

        const typesDir = path.join(projectRoot, '.lumpcode', '.types');
        expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
        await expect(
            fs.access(path.join(typesDir, 'lumpcode', 'node_modules', '@lumpcode', 'recipes', 'index.d.ts')),
        ).resolves.toBeUndefined();
        await expect(fs.access(path.join(typesDir, 'lumpcode', 'package.json'))).resolves.toBeUndefined();
    });

    it('LC4 the generated TypeScript stub passes lump-plan with no package.json or node_modules', async () => {
        await fs.writeFile(
            path.join(projectRoot, '.lumpcode', 'project.json'),
            `${JSON.stringify({ projectName: 'p', primaryBranch: 'main' })}\n`,
        );
        await fs.writeFile(path.join(projectRoot, '.lumpcode', 'local.json'), `${JSON.stringify({ mode: 'dedicated' })}\n`);
        expect((await create('plan-me')).success).toBe(true);

        const globalConfigFolderPath = path.join(root, 'global-config');
        await fs.mkdir(globalConfigFolderPath, { recursive: true });
        await withLumpcodeLibraryDir(undefined, async () => {
            const plan = await lumpPlanCommand.handlerMaker({
                projectRoot,
                localConfigFolderPath: path.join(projectRoot, '.lumpcode'),
                globalConfigFolderPath,
            })({ options: {}, arguments: { lumpName: 'plan-me' } });
            expect(plan.success).toBe(true);
        });
        await expect(fs.access(path.join(projectRoot, 'package.json'))).rejects.toThrow();
    });
});
