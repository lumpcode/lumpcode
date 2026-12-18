import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { AgentCommandFn, CommandDescriptor, ContextsFn, CreateAgentInput, RunLumpInput } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import { CLI_VERSION } from '../cliVersion';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import {
    ensurePresetCommandsInstalled,
    installPresetCommands,
    listBundledPresetCommandNames,
    resolveInstalledPresetsDir,
} from './main';

const bundlePresetsDir = path.resolve(__dirname, '../../presets/commands');
const jsConfigFixturesDir = path.resolve(__dirname, '../jsConfigToRunLumpInput/__fixtures__');

const DEFAULT_TEST_LOCAL_CONFIG = path.join('/tmp', 'project', '.lumpcode');
const DEFAULT_TEST_GLOBAL_CONFIG = path.join('/tmp', 'project', '.lumpcode-global-fixture');
const DEFAULT_TEST_WORKSPACE = path.join('/tmp', 'project');
const DEFAULT_TEST_PROJECT_BASE_BRANCH = 'main';

const stubCommandFn: AgentCommandFn = () => ({ executable: 'test-cli', args: ['-p'] });
const stubContexts: ContextsFn = () => [{ name: 'ctx1', variables: { FILE: 'a.ts' } }];

function makeConfig(overrides: Partial<LumpJsConfig> = {}): LumpJsConfig {
    return {
        contexts: stubContexts,
        agent: { command: { command: stubCommandFn } },
        workflow: async ({ agent }) => { await agent.prompt('do something'); },
        ...overrides,
    } as LumpJsConfig;
}

function resolveJsConf(
    configOverrides: Partial<LumpJsConfig>,
    opts: {
        lumpName?: string;
        localConfigFolderPath?: string;
        globalConfigFolderPath?: string;
        projectBaseBranch?: string;
        executionWorkspacePath?: string;
    } = {},
) {
    return jsConfigToRunLumpInput({
        config: makeConfig(configOverrides),
        lumpName: opts.lumpName ?? 'my-lump',
        localConfigFolderPath: opts.localConfigFolderPath ?? DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: opts.globalConfigFolderPath ?? DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: opts.projectBaseBranch ?? DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: opts.executionWorkspacePath ?? DEFAULT_TEST_WORKSPACE,
    });
}

type AgentCall = Parameters<CreateAgentInput['runAgentCall']>[0];

/** Sends `prompt` through the resolved lump's createAgent; returns the preset call and the argv it builds. */
async function promptThroughAgent(data: RunLumpInput, prompt: string): Promise<{
    call: AgentCall;
    descriptor: CommandDescriptor | null | undefined | void;
}> {
    const calls: AgentCall[] = [];
    const context = { name: 'ctx', variables: {} };
    const lumpVariables = data.lumpVariables ?? {};
    const agent = data.createAgent!({
        context,
        lumpVariables,
        projectRoot: '/tmp',
        workspacePath: '/tmp',
        runAgentCall: async (call) => {
            calls.push(call);
            return { output: '', succeeded: true, exitCode: 0, timedOut: false };
        },
    });
    await agent.prompt(prompt);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    const descriptor = await call.commandFn({
        context,
        prompt: call.prompt,
        lumpVariables,
        model: call.model,
        extraArgs: call.extraArgs,
        options: call.options ?? {},
        projectRoot: '/tmp',
        workspacePath: '/tmp',
        sessionId: call.sessionId,
    });
    return { call, descriptor };
}

/** Puts a fake `cursor-agent` on PATH whose `create-chat` prints `test-chat-id`. */
async function withFakeCursorAgent(run: () => Promise<void>) {
    const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-fake-cursor-agent-'));
    const previousPath = process.env.PATH;
    try {
        const bin = path.join(binDir, 'cursor-agent');
        await fs.writeFile(bin, '#!/bin/sh\necho test-chat-id\n', 'utf-8');
        await fs.chmod(bin, 0o755);
        process.env.PATH = `${binDir}${path.delimiter}${previousPath ?? ''}`;
        await run();
    } finally {
        process.env.PATH = previousPath;
        await fs.rm(binDir, { recursive: true, force: true });
    }
}

function assertSuccess<T>(result: { success: true; data: T } | { success: false; data: string }): T {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('unreachable');
    return result.data;
}

async function withInstalledPresets(run: (globalConfigFolderPath: string) => Promise<void>) {
    const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-preset-resolution-'));
    try {
        const installResult = await ensurePresetCommandsInstalled({
            globalConfigFolderPath,
            bundlePresetsDir,
        });
        expect(installResult.success).toBe(true);
        await run(globalConfigFolderPath);
    } finally {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    }
}

/** Every bundled preset and `utils/` file, relative to the presets folder. */
async function listBundleFiles(): Promise<string[]> {
    const utils = (await fs.readdir(path.join(bundlePresetsDir, 'utils'))).filter((name) => name.endsWith('.js'));
    return [...await listBundledPresetCommandNames(bundlePresetsDir), ...utils.map((name) => path.join('utils', name))];
}

async function expectFolderEqualsBundle(presetsDir: string) {
    for (const relative of await listBundleFiles()) {
        expect(await fs.readFile(path.join(presetsDir, relative), 'utf-8'), relative)
            .toBe(await fs.readFile(path.join(bundlePresetsDir, relative), 'utf-8'));
    }
}

const CUSTOM_CURSOR = 'export const command = () => ({ executable: "custom" });';

describe('resolveInstalledPresetsDir', () => {
    it('returns <global>/commands/presets/<version>', () => {
        expect(resolveInstalledPresetsDir({ globalConfigFolderPath: '/tmp/g/.lumpcode', version: '0.12.0' }))
            .toBe(path.join('/tmp/g/.lumpcode', 'commands', 'presets', '0.12.0'));
    });
});

describe('installPresetCommands', () => {
    it('installs bundled presets when missing', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' });
            const result = await installPresetCommands({
                bundlePresetsDir,
                globalConfigFolderPath,
                version: '0.12.0',
            });
            expect(result).toEqual({ installed: true, count: (await listBundledPresetCommandNames(bundlePresetsDir)).length });

            for (const name of await listBundledPresetCommandNames(bundlePresetsDir)) {
                const dest = path.join(presetsDir, name);
                const installed = await fs.readFile(dest, 'utf-8');
                const source = await fs.readFile(path.join(bundlePresetsDir, name), 'utf-8');
                expect(installed).toBe(source);
            }

            const utilsDest = path.join(presetsDir, 'utils', 'resolvePresetExtraArgs.js');
            const utilsSource = path.join(bundlePresetsDir, 'utils', 'resolvePresetExtraArgs.js');
            expect(await fs.readFile(utilsDest, 'utf-8')).toBe(await fs.readFile(utilsSource, 'utf-8'));
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('does not list preset utils helpers as invokable command names', async () => {
        const names = await listBundledPresetCommandNames(bundlePresetsDir);
        expect(names).not.toContain('resolvePresetExtraArgs.js');
        expect(names).not.toContain('utils');
    });

    it('lists claude-code, opencode, and codex bundled preset command names (I1)', async () => {
        const names = await listBundledPresetCommandNames(bundlePresetsDir);
        expect(names).toContain('claude-code.js');
        expect(names).toContain('opencode.js');
        expect(names).toContain('codex.js');
        expect(names).toContain('cursor.js');
        expect(names).toContain('copilot.js');
    });

    it('does not list utils helpers when new presets are present (I2)', async () => {
        const names = await listBundledPresetCommandNames(bundlePresetsDir);
        expect(names).toContain('claude-code.js');
        expect(names).toContain('opencode.js');
        expect(names).toContain('codex.js');
        expect(names).not.toContain('resolvePresetExtraArgs.js');
        expect(names).not.toContain('utils');
        expect(names.every((name) => !name.startsWith('utils/'))).toBe(true);
    });

    it('does not overwrite existing preset files by default', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const destDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' });
            await fs.mkdir(destDir, { recursive: true });
            await fs.writeFile(path.join(destDir, 'cursor.js'), CUSTOM_CURSOR);

            const result = await installPresetCommands({
                bundlePresetsDir,
                globalConfigFolderPath,
                version: '0.12.0',
            });
            expect(result.installed).toBe(true);

            const cursorContents = await fs.readFile(path.join(destDir, 'cursor.js'), 'utf-8');
            expect(cursorContents).toContain('custom');
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('overwrites existing preset files when overwrite is true', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const destDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' });
            await fs.mkdir(destDir, { recursive: true });
            await fs.writeFile(path.join(destDir, 'cursor.js'), CUSTOM_CURSOR);

            const result = await installPresetCommands({
                bundlePresetsDir,
                globalConfigFolderPath,
                version: '0.12.0',
                overwrite: true,
            });
            expect(result.installed).toBe(true);

            const cursorContents = await fs.readFile(path.join(destDir, 'cursor.js'), 'utf-8');
            const source = await fs.readFile(path.join(bundlePresetsDir, 'cursor.js'), 'utf-8');
            expect(cursorContents).toBe(source);
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('returns missing-bundle-presets when the bundle directory is absent', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const result = await installPresetCommands({
                bundlePresetsDir: path.join(globalConfigFolderPath, 'missing-presets'),
                globalConfigFolderPath,
                version: '0.12.0',
            });
            expect(result).toEqual({ installed: false, reason: 'missing-bundle-presets' });
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });
});

describe('ensurePresetCommandsInstalled', () => {
    it('wraps installPresetCommands as Success/Failure', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const result = await ensurePresetCommandsInstalled({
                globalConfigFolderPath,
                bundlePresetsDir,
                overwrite: true,
            });
            expect(result.success).toBe(true);
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('returns failure when the bundle directory is absent', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const result = await ensurePresetCommandsInstalled({
                globalConfigFolderPath,
                bundlePresetsDir: path.join(globalConfigFolderPath, 'missing-presets'),
            });
            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.data).toContain('missing-bundle-presets');
            }
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('upgrade without postinstall: installs the new version folder and leaves 0.11 files alone', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const oldDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.11.0' });
            const rootCursor = path.join(globalConfigFolderPath, 'commands', 'presets', 'cursor.js');
            await fs.mkdir(oldDir, { recursive: true });
            await fs.writeFile(path.join(oldDir, 'cursor.js'), CUSTOM_CURSOR);
            await fs.writeFile(rootCursor, CUSTOM_CURSOR);

            const result = await ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir, version: '0.12.0' });
            expect(result.success).toBe(true);

            await expectFolderEqualsBundle(resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' }));
            expect(await fs.readFile(path.join(oldDir, 'cursor.js'), 'utf-8')).toBe(CUSTOM_CURSOR);
            expect(await fs.readFile(rootCursor, 'utf-8')).toBe(CUSTOM_CURSOR);
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('restores missing files in an existing version folder and keeps custom ones', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' });
            expect((await ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir, version: '0.12.0' })).success).toBe(true);
            await fs.writeFile(path.join(presetsDir, 'cursor.js'), CUSTOM_CURSOR);
            await fs.rm(path.join(presetsDir, 'codex.js'));

            expect((await ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir, version: '0.12.0' })).success).toBe(true);

            expect(await fs.readFile(path.join(presetsDir, 'codex.js'), 'utf-8'))
                .toBe(await fs.readFile(path.join(bundlePresetsDir, 'codex.js'), 'utf-8'));
            expect(await fs.readFile(path.join(presetsDir, 'cursor.js'), 'utf-8')).toBe(CUSTOM_CURSOR);
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('overwrite rewrites only the given version folder', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const oldDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.11.0' });
            const newDir = resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' });
            for (const dir of [oldDir, newDir]) {
                await fs.mkdir(dir, { recursive: true });
                await fs.writeFile(path.join(dir, 'cursor.js'), CUSTOM_CURSOR);
            }

            const result = await ensurePresetCommandsInstalled({
                globalConfigFolderPath,
                bundlePresetsDir,
                version: '0.12.0',
                overwrite: true,
            });
            expect(result.success).toBe(true);

            await expectFolderEqualsBundle(newDir);
            expect(await fs.readFile(path.join(oldDir, 'cursor.js'), 'utf-8')).toBe(CUSTOM_CURSOR);
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('defaults the version to CLI_VERSION', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            expect((await ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir })).success).toBe(true);
            await expectFolderEqualsBundle(resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION }));
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });

    it('two concurrent installs of a missing folder both succeed with the bundle bytes', async () => {
        const globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-presets-'));
        try {
            const results = await Promise.all([
                ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir, version: '0.12.0' }),
                ensurePresetCommandsInstalled({ globalConfigFolderPath, bundlePresetsDir, version: '0.12.0' }),
            ]);
            expect(results.map((result) => result.success)).toEqual([true, true]);
            await expectFolderEqualsBundle(resolveInstalledPresetsDir({ globalConfigFolderPath, version: '0.12.0' }));
        } finally {
            await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        }
    });
});

// agent-config: unskip in the impl stage (the lump's agent replaces its command).
describe.skip('installed preset command resolution', () => {
    it('should fall back to a shipped preset when local and global overrides are missing', async () => {
        await withInstalledPresets((globalConfigFolderPath) => withFakeCursorAgent(async () => {
            const data = assertSuccess(await resolveJsConf(
                { agent: { command: 'cursor' } } as Partial<LumpJsConfig>,
                {
                    localConfigFolderPath: path.join(jsConfigFixturesDir, 'nonexistent-local'),
                    globalConfigFolderPath,
                },
            ));
            const { call, descriptor } = await promptThroughAgent(data, 'hello');
            expect(call.commandName).toBe('cursor');
            expect(call.commandFn.commandName).toBe('cursor');
            expect(call.sessionId).toBe('test-chat-id');
            expect(descriptor).toEqual({
                executable: 'cursor-agent',
                args: [
                    '-p',
                    'hello',
                    '--output-format',
                    'stream-json',
                    '--force',
                    '--trust',
                    '--workspace',
                    '/tmp',
                    '--sandbox',
                    'enabled',
                    '--model',
                    'auto',
                    '--resume',
                    'test-chat-id',
                ],
            });
        }));
    });

    it('should set CURSOR_CONFIG_DIR when cursorConfigDir is in agent.options.permissions', async () => {
        await withInstalledPresets((globalConfigFolderPath) => withFakeCursorAgent(async () => {
            const data = assertSuccess(await resolveJsConf(
                {
                    agent: {
                        command: 'cursor',
                        options: { permissions: { cursorConfigDir: '.lumpcode/cursor' } },
                    },
                } as Partial<LumpJsConfig>,
                {
                    localConfigFolderPath: path.join(jsConfigFixturesDir, 'nonexistent-local'),
                    globalConfigFolderPath,
                },
            ));
            const { call, descriptor } = await promptThroughAgent(data, 'hello');
            expect(call.sessionId).toBe('test-chat-id');
            expect(descriptor).toEqual({
                executable: 'cursor-agent',
                env: { CURSOR_CONFIG_DIR: path.join('/tmp', '.lumpcode/cursor') },
                args: [
                    '-p',
                    'hello',
                    '--output-format',
                    'stream-json',
                    '--force',
                    '--trust',
                    '--workspace',
                    '/tmp',
                    '--sandbox',
                    'enabled',
                    '--model',
                    'auto',
                    '--resume',
                    'test-chat-id',
                ],
            });
        }));
    });

    it('should resolve the copilot preset with the session from createSession', async () => {
        await withInstalledPresets(async (globalConfigFolderPath) => {
            const data = assertSuccess(await resolveJsConf(
                { agent: { command: 'copilot' } } as Partial<LumpJsConfig>,
                {
                    localConfigFolderPath: path.join(jsConfigFixturesDir, 'nonexistent-local'),
                    globalConfigFolderPath,
                },
            ));
            const { call, descriptor } = await promptThroughAgent(data, 'hello');
            expect(call.commandName).toBe('copilot');
            expect(call.commandFn.commandName).toBe('copilot');
            expect(call.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            expect(descriptor).toEqual({
                executable: 'copilot',
                args: [
                    '-p',
                    'hello',
                    '--output-format',
                    'json',
                    '--no-ask-user',
                    '--allow-all-tools',
                    '--deny-tool=shell(git commit)',
                    '--deny-tool=shell(git push)',
                    '--model',
                    'auto',
                    '--session-id',
                    call.sessionId,
                ],
            });
        });
    });

    it('should apply copilot writablePaths via allow-tool flags', async () => {
        await withInstalledPresets(async (globalConfigFolderPath) => {
            const data = assertSuccess(await resolveJsConf(
                {
                    agent: {
                        command: 'copilot',
                        options: {
                            permissions: {
                                writablePaths: ['packages/core/src/**'],
                                denyShell: ['shell(rm)'],
                            },
                        },
                    },
                } as Partial<LumpJsConfig>,
                {
                    localConfigFolderPath: path.join(jsConfigFixturesDir, 'nonexistent-local'),
                    globalConfigFolderPath,
                },
            ));
            const { call, descriptor } = await promptThroughAgent(data, 'hello');
            expect(descriptor).toEqual({
                executable: 'copilot',
                args: [
                    '-p',
                    'hello',
                    '--output-format',
                    'json',
                    '--no-ask-user',
                    '--allow-tool=read',
                    '--allow-tool=write(packages/core/src/**)',
                    '--allow-tool=shell(*)',
                    '--deny-tool=shell(git commit)',
                    '--deny-tool=shell(git push)',
                    '--deny-tool=shell(rm)',
                    '--model',
                    'auto',
                    '--session-id',
                    call.sessionId,
                ],
            });
        });
    });

    it('should fail with an actionable error for an unknown command name', async () => {
        await withInstalledPresets(async (globalConfigFolderPath) => {
            const result = await resolveJsConf(
                { agent: { command: 'unknown-agent' } } as Partial<LumpJsConfig>,
                {
                    localConfigFolderPath: path.join(jsConfigFixturesDir, 'nonexistent-local'),
                    globalConfigFolderPath,
                },
            );
            // The lump's agent.command tag loads with the config, so the resolve fails.
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toContain("Failed to load command module 'unknown-agent'");
        });
    });
});
