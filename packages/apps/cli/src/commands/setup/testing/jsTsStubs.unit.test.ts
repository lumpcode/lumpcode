import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import * as core from '@lumpcode/core';

import {
    createTempTestDirs,
    initBareRemoteAndCheckout,
    removeTempTestDirs,
} from '../../../utils';
import * as installRunAbortHandlersModule from '../../../utils/installRunAbortHandlers';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import * as runLumpFromLumpNameModule from '../../../utils/runLumpFromLumpName';
import type { ContextMatchFn } from '../../../types';
import {
    CLI_VERSION,
    createFakeLumpcodeLibrary,
    withLumpcodeLibraryDir,
} from '../../../testing/authoringLibraryFixtures';
import { killWorkerFixtures, WORKER_PROCESS_FIXTURE, workerSnapshot } from '../../../testing/workerProcessFixture';
import { command, type Injections, type SetupPrompter } from '../main';

const README_CONTEXT = { name: 'README', variables: { FILE: 'README.md' } };
const ORIGINAL_PATH = process.env.PATH;
const MATCH_INPUT: Omit<Parameters<ContextMatchFn>[0], 'codeBasePath'> = {
    codeBasePaths: [],
    lumpVariables: {},
    discoveryBranch: 'main',
};

type GeneratedJsStub = {
    contextMatchFn: ContextMatchFn;
    command: string;
    workflow: unknown;
};

function defaultPrompter(overrides: Partial<SetupPrompter> = {}): SetupPrompter {
    return {
        confirm: async ({ defaultValue }) => defaultValue,
        select: async ({ choices }) => choices[0]!.value,
        input: async ({ defaultValue }) => defaultValue ?? '',
        pause: async () => {},
        ...overrides,
    };
}

function makeHandler(injections: Injections = {}) {
    return command.handlerMaker({ isInteractive: () => true, ...injections });
}

function isolatedPath(binDir: string): string {
    const dirs = [binDir, path.dirname(process.execPath)];
    try {
        const git = execSync(process.platform === 'win32' ? 'where git' : 'command -v git', {
            encoding: 'utf-8',
        })
            .split(/\r?\n/)[0]
            ?.trim();
        if (git) dirs.push(path.dirname(git));
    } catch {
        // keep node + bin dir
    }
    return dirs.join(path.delimiter);
}

async function writeFakeBin(binDir: string, name: string) {
    await fs.mkdir(binDir, { recursive: true });
    if (process.platform === 'win32') {
        await fs.writeFile(path.join(binDir, `${name}.cmd`), '@echo off\r\nexit /b 0\r\n');
        return;
    }
    await fs.writeFile(path.join(binDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function planOk(
    projectRoot: string,
): Awaited<ReturnType<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>> {
    return core.success({
        lumpName: 'myFirstLump',
        valid: true,
        disabled: false,
        discoveryBranch: 'main',
        baseBranch: 'main',
        executionWorkspacePath: projectRoot,
        mode: 'shared',
        workspaceStrategy: 'checkout',
        contexts: [README_CONTEXT],
        todoContextNames: [README_CONTEXT.name],
    });
}

function isFormatSelect(choices: { value: string }[]): boolean {
    const values = choices.map((choice) => choice.value);
    return values.includes('js') && values.includes('ts');
}

function isAuthoringPkgConfirm(message: string): boolean {
    return /cli-utils|recipes|authoring/i.test(message);
}

function isNpmInstallAuthoring(cmd: string): boolean {
    return /npm\s+install/.test(cmd) && /@lumpcode\/cli-utils/.test(cmd) && /@lumpcode\/recipes/.test(cmd);
}

function formatPrompter(format: 'js' | 'ts', extra: Partial<SetupPrompter> = {}): SetupPrompter {
    return defaultPrompter({
        ...extra,
        select: async (input) => {
            if (isFormatSelect(input.choices)) return format;
            if (extra.select) return extra.select(input);
            return input.choices[0]!.value;
        },
    });
}

describe('setup command — js/ts stubs', () => {
    let projectRoot: string;
    let remoteDir: string;
    let npmInstallOk: boolean;
    let execAsyncSpy: MockInstance<typeof core.execAsync>;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir } = await createTempTestDirs({
            prefix: 'lump-setup-js-ts-',
            global: false,
            mkdirLocalConfig: false,
        }));
        const binDir = path.join(projectRoot, '.setup-bins');
        initBareRemoteAndCheckout({ projectRoot, remoteDir });
        await fs.writeFile(path.join(projectRoot, 'README.md'), '# hi\n');
        await writeFakeBin(binDir, 'cursor-agent');
        process.env.PATH = isolatedPath(binDir);

        vi.spyOn(planLumpFromJsConfigModule, 'planLumpFromJsConfig').mockResolvedValue(planOk(projectRoot));
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
            core.success({
                skipped: false,
                result: {
                    branchName: 'lump/myFirstLump/README',
                    contextNames: ['README'],
                    contextRunStateList: [],
                },
            }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
        );
        globalConfigFolderPath = await fs.mkdtemp(path.join(path.dirname(projectRoot), 'lump-setup-js-ts-global-'));
        vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers').mockReturnValue(() => {});

        npmInstallOk = true;
        const actualExecAsync = core.execAsync;
        execAsyncSpy = vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
            if (/npx\s+skills\s+add/.test(String(cmd))) {
                return core.success({ stdout: '', stderr: '' });
            }
            if (isNpmInstallAuthoring(String(cmd))) {
                if (!npmInstallOk) {
                    return core.failure({
                        message: 'npm failed',
                        reason: 'exit' as const,
                        info: { command: String(cmd), stdout: '', stderr: 'npm failed' },
                    });
                }
                return core.success({ stdout: '', stderr: '' });
            }
            return actualExecAsync(cmd, opts);
        });
    });

    afterEach(async () => {
        process.env.PATH = ORIGINAL_PATH;
        vi.restoreAllMocks();
        // No launch: these stubs never leave a worker (no supervisor lock holder, no state.json).
        const workers = await workerSnapshot(globalConfigFolderPath);
        await killWorkerFixtures(globalConfigFolderPath);
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        await removeTempTestDirs({ projectRoot, remoteDir });
        expect(workers).toEqual([]);
    });

    async function runSetup(prompter: SetupPrompter) {
        return makeHandler({ prompter, globalConfigFolderPath, entryScript: WORKER_PROCESS_FIXTURE })({
            options: { projectPath: projectRoot },
            arguments: {},
        });
    }

    function lumpConfigPath(fileName: string): string {
        return path.join(projectRoot, '.lumpcode', 'lumps', 'myFirstLump', fileName);
    }

    function npmInstallCalls(): string[] {
        return execAsyncSpy.mock.calls
            .filter(([cmd, opts]) => isNpmInstallAuthoring(String(cmd)) && opts?.cwd === projectRoot)
            .map(([cmd]) => String(cmd));
    }

    it.each(['js', 'ts'] as const)(
        'writes a contextMatchFn stub for %s over the format default suffix',
        async (format) => {
            await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
            await fs.writeFile(path.join(projectRoot, 'src', 'foo.bar.js'), 'export const n = 1;\n');
            await fs.writeFile(path.join(projectRoot, 'src', 'foo.bar.ts'), 'export const n = 1;\n');
            const result = await runSetup(formatPrompter(format));
            expect(result.success).toBe(true);
            expect(await fs.access(lumpConfigPath(`config.${format}`)).then(() => true)).toBe(true);
            expect(await fs.access(lumpConfigPath('config.json')).then(() => true, () => false)).toBe(false);

            const source = await fs.readFile(lumpConfigPath(`config.${format}`), 'utf-8');
            expect(source).toMatch(/contextMatchFn/);
            expect(source).toMatch(/contextNameFromPath/);
            expect(source).toContain('command: "cursor",');
            expect(source).toContain('await agent.prompt(`Improve the code at @${context.variables.FILE}.`);');
            expect(source).not.toMatch(/\bprompt:/);
            expect(source).not.toMatch(/defineConfig/);
            expect(source).not.toMatch(/@lumpcode\/recipes/);
            expect(source).not.toMatch(/\bbaseBranch\b/);
            if (format === 'ts') {
                expect(source).toContain('} satisfies LumpJsConfig;');
                expect(source).not.toMatch(/^import \{/m);
            } else {
                expect(source).not.toMatch(/import|satisfies/);
            }

            if (format === 'js') {
                const loaded = (await import(pathToFileURL(lumpConfigPath('config.js')).href)).default as GeneratedJsStub;
                expect(loaded.command).toBe('cursor');
                expect(loaded.workflow).toEqual(expect.any(Function));
                expect(loaded).not.toHaveProperty('prompt');
                expect(loaded).not.toHaveProperty('baseBranch');
                expect(await loaded.contextMatchFn({ ...MATCH_INPUT, codeBasePath: { path: 'src', isDir: true } })).toBeNull();
                expect(
                    await loaded.contextMatchFn({ ...MATCH_INPUT, codeBasePath: { path: 'src/hello.ts', isDir: false } }),
                ).toBeNull();
                expect(
                    await loaded.contextMatchFn({
                        ...MATCH_INPUT,
                        codeBasePath: { path: 'node_modules/leftpad/index.js', isDir: false },
                    }),
                ).toBeNull();
                expect(
                    await loaded.contextMatchFn({ ...MATCH_INPUT, codeBasePath: { path: 'src/foo.bar.js', isDir: false } }),
                ).toEqual({ contextName: 'src-foo-bar', filePathVariableName: 'FILE' });
            } else {
                expect(source).toMatch(/endsWith\("\.ts"\)/);
                expect(source).toMatch(/node_modules/);
            }
        },
    );

    it('asks for a suffix when no scanned file ends with .js', async () => {
        await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
        await fs.writeFile(path.join(projectRoot, 'src', 'app.ts'), 'export {}\n');
        let suffixAsks = 0;
        const result = await runSetup(
            formatPrompter('js', {
                input: async ({ message, defaultValue }) => {
                    if (/suffix|extension/i.test(message)) {
                        suffixAsks += 1;
                        return '.ts';
                    }
                    return defaultValue ?? '';
                },
            }),
        );
        expect(result.success).toBe(true);
        expect(suffixAsks).toBeGreaterThanOrEqual(1);
        const loaded = (await import(pathToFileURL(lumpConfigPath('config.js')).href)).default as GeneratedJsStub;
        expect(await loaded.contextMatchFn({ ...MATCH_INPUT, codeBasePath: { path: 'src/app.js', isDir: false } })).toBeNull();
        expect(await loaded.contextMatchFn({ ...MATCH_INPUT, codeBasePath: { path: 'src/app.ts', isDir: false } })).toEqual({
            contextName: 'src-app',
            filePathVariableName: 'FILE',
        });
    });

    it('offers TypeScript first and JavaScript, never JSON', async () => {
        await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
        await fs.writeFile(path.join(projectRoot, 'src', 'hello.ts'), 'export {}\n');
        const formatChoices: string[][] = [];
        const result = await runSetup(
            defaultPrompter({
                select: async ({ choices }) => {
                    const values = choices.map((choice) => choice.value);
                    if (isFormatSelect(choices)) formatChoices.push(values);
                    return values[0]!;
                },
            }),
        );
        expect(result.success).toBe(true);
        expect(formatChoices).toEqual([['ts', 'js']]);
        expect(await fs.access(lumpConfigPath('config.ts')).then(() => true)).toBe(true);
    });

    it('skips the stub write when a lump config already exists', async () => {
        const existing = "export default { workflow: async () => ({ message: 'existing' }) };\n";
        await fs.mkdir(path.dirname(lumpConfigPath('config.ts')), { recursive: true });
        await fs.writeFile(path.join(projectRoot, '.lumpcode', 'project.json'), `${JSON.stringify({ projectName: 'already', primaryBranch: 'main' }, null, 2)}\n`);
        await fs.writeFile(
            path.join(projectRoot, '.lumpcode', 'local.json'),
            `${JSON.stringify({ mode: 'shared', primaryBranch: 'main' }, null, 2)}\n`,
        );
        await fs.writeFile(lumpConfigPath('config.ts'), existing);

        await runSetup(formatPrompter('js'));
        expect(await fs.access(lumpConfigPath('config.js')).then(() => true, () => false)).toBe(false);
        expect(await fs.readFile(lumpConfigPath('config.ts'), 'utf-8')).toBe(existing);
        expect(npmInstallCalls()).toHaveLength(0);
    });

    describe('authoring packages come with lumpcode (cli-bundled-authoring-packages)', () => {
        function packageManagerCalls(): string[] {
            return execAsyncSpy.mock.calls
                .map(([cmd]) => String(cmd))
                .filter((cmd) => /\b(npm|pnpm|yarn|bun)\b/.test(cmd) && /\b(install|add|i)\b/.test(cmd));
        }

        it.each(['js', 'ts'] as const)(
            'never asks to install a package, never runs a package manager, never writes package.json (%s)',
            async (format) => {
                await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
                await fs.writeFile(path.join(projectRoot, 'src', 'hello.ts'), 'export {}\n');
                await fs.writeFile(path.join(projectRoot, 'src', 'hello.js'), 'export {}\n');
                const confirms: string[] = [];
                const result = await runSetup(
                    formatPrompter(format, {
                        confirm: async (input) => {
                            confirms.push(input.message);
                            return input.defaultValue;
                        },
                    }),
                );
                expect(result.success).toBe(true);
                expect(confirms.filter(isAuthoringPkgConfirm)).toEqual([]);
                expect(packageManagerCalls()).toEqual([]);
                expect(await fs.access(path.join(projectRoot, 'package.json')).then(() => true, () => false)).toBe(false);
                expect(await fs.access(path.join(projectRoot, 'node_modules')).then(() => true, () => false)).toBe(false);
            },
        );

        it('writes a TypeScript stub that imports its type from lumpcode', async () => {
            await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
            await fs.writeFile(path.join(projectRoot, 'src', 'hello.ts'), 'export {}\n');
            const result = await runSetup(formatPrompter('ts'));
            expect(result.success).toBe(true);

            const source = await fs.readFile(lumpConfigPath('config.ts'), 'utf-8');
            expect(source).toContain("import type { LumpJsConfig } from 'lumpcode';");
            expect(source).not.toContain('@lumpcode/cli-utils');
        });

        it('writes .lumpcode/tsconfig.json and .lumpcode/.types/ from LUMPCODE_LIBRARY_DIR', async () => {
            await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
            await fs.writeFile(path.join(projectRoot, 'src', 'hello.ts'), 'export {}\n');
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.setup-global'),
                version: '0.0.9',
            });

            const result = await withLumpcodeLibraryDir(libraryDir, () => runSetup(formatPrompter('ts')));
            expect(result.success).toBe(true);

            const tsconfig = JSON.parse(
                await fs.readFile(path.join(projectRoot, '.lumpcode', 'tsconfig.json'), 'utf-8'),
            ) as { compilerOptions: { paths?: Record<string, string[]> } };
            expect(tsconfig.compilerOptions.paths).toEqual({
                lumpcode: ['../node_modules/lumpcode', './.types/lumpcode'],
            });
            const typesDir = path.join(projectRoot, '.lumpcode', '.types');
            expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
            await expect(
                fs.access(path.join(typesDir, 'lumpcode', 'node_modules', '@lumpcode', 'cli-utils', 'index.d.ts')),
            ).resolves.toBeUndefined();
        });
    });
});
