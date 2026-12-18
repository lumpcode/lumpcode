import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { runLump, success, type Agent, type AgentCommandFn } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../types';
import { createTempTestDirs, initLocalGitRepo, removeTempTestDirs } from '../..';
import { jsConfigToRunLumpInput } from '../main';
import { lumpHistoryFilePath } from '../../lumpHistoryFilePath';
import { noopLogger } from '../../noopLogger';
import { MIGRATE_0_12_DOCS_URL } from '../../validateLumpJsConfigFields';
import * as validateModule from '../../validateLumpJsConfigFields';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A command module whose createSession appends each id it creates to `createdFile`. */
function commandModuleSource(input: {
    name: string;
    argvFile: string;
    createdFile: string;
}): string {
    const printExpr = JSON.stringify(`process.stdout.write(${JSON.stringify(`${input.name}\n`)})`);
    return [
        `import { appendFileSync } from 'node:fs';`,
        `const name = ${JSON.stringify(input.name)};`,
        `let created = 0;`,
        `export const createSession = async () => {`,
        `    created += 1;`,
        `    const id = name + '-' + created;`,
        `    appendFileSync(${JSON.stringify(input.createdFile)}, id + '\\n');`,
        `    return id;`,
        `};`,
        `export const command = async ({ prompt, sessionId }) => {`,
        `    appendFileSync(${JSON.stringify(input.argvFile)}, JSON.stringify({ command: name, prompt, sessionId }) + '\\n');`,
        `    return { executable: process.execPath, args: ['-e', ${printExpr}] };`,
        `};`,
        '',
    ].join('\n');
}

/** A 0.11 command module that still exports setup and teardown. */
function lifecycleModuleSource(): string {
    return [
        `export const setup = () => ({ sessionId: 'from-setup' });`,
        `export const command = async () => ({ executable: process.execPath, args: ['-e', ''] });`,
        `export const teardown = () => {};`,
        '',
    ].join('\n');
}

function tieredModuleSource(argvFile: string): string {
    const printExpr = JSON.stringify('process.stdout.write("tiered\\n")');
    return [
        `import { appendFileSync } from 'node:fs';`,
        `import type { AgentCommandModule } from 'lumpcode';`,
        `type TierOptions = { tier: string; permissions?: { mode: string } };`,
        `const tiered: AgentCommandModule<TierOptions> = {`,
        `    command: async ({ prompt, sessionId, options }) => {`,
        `        appendFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ prompt, sessionId, options }) + '\\n');`,
        `        return { executable: process.execPath, args: ['-e', ${printExpr}] };`,
        `    },`,
        `};`,
        `export const command = tiered.command;`,
        '',
    ].join('\n');
}

/** Runs one context of `config` through jsConfigToRunLumpInput and runLump with no git. */
async function runConfig(input: {
    config: LumpJsConfig;
    lumpName: string;
    dirs: Awaited<ReturnType<typeof createTempTestDirs>>;
}) {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = input.dirs;
    const resolved = await jsConfigToRunLumpInput({
        config: input.config,
        lumpName: input.lumpName,
        localConfigFolderPath,
        globalConfigFolderPath: globalConfigFolderPath!,
        projectBaseBranch: 'main',
        executionWorkspacePath: projectRoot,
        logger: noopLogger,
    });
    expect(resolved.success, resolved.success ? '' : resolved.data).toBe(true);
    if (!resolved.success) throw new Error(resolved.data);
    return runLump({
        ...resolved.data,
        setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
        teardownWorkspaceFn: async () => '',
        gitAddCommitFn: async () => success(undefined),
        gitPushFn: async () => success(undefined),
    });
}

async function readArgvFile<T>(argvFile: string): Promise<T[]> {
    return (await readFile(argvFile, 'utf8'))
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as T);
}

// agent-config: unskip in the impl stage (the lump's agent replaces its command).
describe.skip('workflow agent sessions', () => {
    it('runs two fixture presets from one workflow, loading each on first use', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-sessions-', remote: false });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const argvFile = path.join(projectRoot, 'argv.jsonl');
            const createdFile = path.join(projectRoot, 'created.txt');
            const commandsDir = path.join(localConfigFolderPath, 'commands');
            await mkdir(commandsDir, { recursive: true });
            await writeFile(path.join(commandsDir, 'alpha.ts'), commandModuleSource({
                name: 'alpha',
                argvFile,
                createdFile,
            }));
            await writeFile(path.join(commandsDir, 'beta.ts'), commandModuleSource({
                name: 'beta',
                argvFile,
                createdFile,
            }));

            let transcript = '';
            const config = {
                agent: { command: 'alpha' },
                contexts: [{ name: 'ctx', variables: {} }],
                keepHistory: true,
                workflow: async ({ agent }: { agent: Agent }) => {
                    await agent.prompt('via-default');
                    const beta = await agent.session('beta');
                    await beta.prompt('via-beta');
                },
            } as LumpJsConfig;

            const resolved = await jsConfigToRunLumpInput({
                config,
                lumpName: 'agent-sessions',
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
                logger: noopLogger,
                liveStepWrite: (text) => {
                    transcript += text;
                },
            });
            expect(resolved.success, resolved.success ? '' : resolved.data).toBe(true);
            if (!resolved.success) return;

            expect(resolved.data.workflow).toEqual(expect.any(Function));
            expect(resolved.data.createAgent).toEqual(expect.any(Function));

            const run = await runLump({
                ...resolved.data,
                setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
                teardownWorkspaceFn: async () => '',
                gitAddCommitFn: async () => success(undefined),
                gitPushFn: async () => success(undefined),
            });
            expect(run.success, run.success ? '' : run.data.message).toBe(true);

            const argv = (await readFile(argvFile, 'utf8'))
                .split('\n')
                .filter((line) => line.length > 0)
                .map((line) => JSON.parse(line) as { command: string; prompt: string; sessionId: string });
            expect(argv.map((record) => record.command)).toEqual(['alpha', 'beta']);
            expect(argv[0]).toMatchObject({ prompt: 'via-default', sessionId: 'alpha-1' });
            expect(argv[1]).toMatchObject({ prompt: 'via-beta', sessionId: 'beta-1' });
            expect(await readFile(createdFile, 'utf8')).toBe('alpha-1\nbeta-1\n');
            expect(transcript).toContain('alpha\n');
            expect(transcript).toContain('beta\n');

            const history = await readFile(lumpHistoryFilePath({
                projectRoot,
                lumpName: 'agent-sessions',
                contextName: 'ctx',
            }), 'utf8');
            expect(history).toContain('command: >-\n    alpha');
            expect(history).toContain('command: >-\n    beta');
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('gives a custom .lumpcode/commands module a sessionId and the layered options on every call', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-options-', remote: false });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const argvFile = path.join(projectRoot, 'argv.jsonl');
            const commandsDir = path.join(localConfigFolderPath, 'commands');
            await mkdir(commandsDir, { recursive: true });
            await writeFile(path.join(commandsDir, 'tiered.ts'), tieredModuleSource(argvFile));

            const config = {
                agent: { command: 'tiered', options: { permissions: { mode: 'lump' } } },
                contexts: [{ name: 'ctx', variables: {} }],
                workflow: async ({ agent }: { agent: Agent }) => {
                    await agent.prompt('via-default');
                    const session = await agent.session('tiered', { options: { tier: 'session' } });
                    await session.prompt('session-tier');
                    await session.prompt('call-tier', { options: { tier: 'call' } });
                    await session.prompt('call-permissions', { options: { permissions: { mode: 'call' } } });
                },
            } as LumpJsConfig;

            const resolved = await jsConfigToRunLumpInput({
                config,
                lumpName: 'agent-options',
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
                logger: noopLogger,
            });
            expect(resolved.success, resolved.success ? '' : resolved.data).toBe(true);
            if (!resolved.success) return;

            const run = await runLump({
                ...resolved.data,
                setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
                teardownWorkspaceFn: async () => '',
                gitAddCommitFn: async () => success(undefined),
                gitPushFn: async () => success(undefined),
            });
            expect(run.success, run.success ? '' : run.data.message).toBe(true);

            const argv = (await readFile(argvFile, 'utf8'))
                .split('\n')
                .filter((line) => line.length > 0)
                .map((line) => JSON.parse(line) as { prompt: string; sessionId: string; options: object });
            expect(argv).toEqual([
                {
                    prompt: 'via-default',
                    sessionId: expect.stringMatching(UUID),
                    options: { permissions: { mode: 'lump' } },
                },
                {
                    prompt: 'session-tier',
                    sessionId: expect.stringMatching(UUID),
                    options: { permissions: { mode: 'lump' }, tier: 'session' },
                },
                {
                    prompt: 'call-tier',
                    sessionId: argv[1]?.sessionId,
                    options: { permissions: { mode: 'lump' }, tier: 'call' },
                },
                {
                    prompt: 'call-permissions',
                    sessionId: argv[1]?.sessionId,
                    options: { permissions: { mode: 'call' }, tier: 'session' },
                },
            ]);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('fails the load when the default command module still exports setup, naming createSession', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-lifecycle-', remote: false });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const commandsDir = path.join(localConfigFolderPath, 'commands');
            await mkdir(commandsDir, { recursive: true });
            await writeFile(path.join(commandsDir, 'old.ts'), lifecycleModuleSource());

            const resolved = await jsConfigToRunLumpInput({
                config: {
                    agent: { command: 'old' },
                    contexts: [{ name: 'ctx', variables: {} }],
                    workflow: async () => {},
                } as LumpJsConfig,
                lumpName: 'agent-lifecycle',
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
                logger: noopLogger,
            });

            expect(resolved.success).toBe(false);
            expect(resolved.data).toContain(
                "Command module 'old' exports setup and teardown, removed in 0.12.0: "
                + `createSession alone creates sessions. Delete them. See ${MIGRATE_0_12_DOCS_URL}`,
            );
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('gives a module no options from lumpVariables.agentPermissions alone', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-guard-', remote: false });
        const { projectRoot, localConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const argvFile = path.join(projectRoot, 'argv.jsonl');
            const commandsDir = path.join(localConfigFolderPath, 'commands');
            await mkdir(commandsDir, { recursive: true });
            await writeFile(path.join(commandsDir, 'tiered.ts'), tieredModuleSource(argvFile));

            const run = await runConfig({
                dirs,
                lumpName: 'agent-guard',
                config: {
                    agent: { command: 'tiered' },
                    lumpVariables: { agentPermissions: { mode: 'lump' }, model: 'x', extraArgs: ['--x'] },
                    contexts: [{ name: 'ctx', variables: {} }],
                    workflow: async ({ agent }: { agent: Agent }) => {
                        await agent.prompt('via-default');
                    },
                } as LumpJsConfig,
            });
            expect(run.success, run.success ? '' : run.data.message).toBe(true);

            expect(await readArgvFile(argvFile)).toEqual([
                { prompt: 'via-default', sessionId: expect.stringMatching(UUID), options: {} },
            ]);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('runs an imported module object as agent.command with the lump\'s typed options', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-module-', remote: false });
        const { projectRoot, localConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const argvFile = path.join(projectRoot, 'argv.jsonl');
            const agentsDir = path.join(localConfigFolderPath, 'lumps', 'agent-module', 'agents');
            await mkdir(agentsDir, { recursive: true });
            const modulePath = path.join(agentsDir, 'tiered.ts');
            await writeFile(modulePath, tieredModuleSource(argvFile));
            const tiered = await import(modulePath) as { command: AgentCommandFn };

            const run = await runConfig({
                dirs,
                lumpName: 'agent-module',
                config: {
                    agent: { command: tiered, model: 'lump-model', options: { tier: 'lump' } },
                    contexts: [{ name: 'ctx', variables: {} }],
                    workflow: async ({ agent }: { agent: Agent }) => {
                        await agent.prompt('via-default');
                        const session = await agent.session(tiered, { options: { tier: 'session' } });
                        await session.prompt('session-tier');
                    },
                } as LumpJsConfig,
            });
            expect(run.success, run.success ? '' : run.data.message).toBe(true);

            expect(await readArgvFile(argvFile)).toEqual([
                { prompt: 'via-default', sessionId: expect.stringMatching(UUID), options: { tier: 'lump' } },
                { prompt: 'session-tier', sessionId: expect.stringMatching(UUID), options: { tier: 'session' } },
            ]);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('throws AGENT_COMMAND_FILE_PATH for agent.session with a file path', async () => {
        const { AGENT_COMMAND_FILE_PATH } = validateModule as unknown as { AGENT_COMMAND_FILE_PATH: string };
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-file-', remote: false });
        const { projectRoot, localConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const agentsDir = path.join(localConfigFolderPath, 'lumps', 'agent-file', 'agents');
            await mkdir(agentsDir, { recursive: true });
            await writeFile(path.join(agentsDir, 'x.js'), lifecycleModuleSource().split('\n')[1]!);

            let thrown: unknown;
            const run = await runConfig({
                dirs,
                lumpName: 'agent-file',
                config: {
                    contexts: [{ name: 'ctx', variables: {} }],
                    workflow: async ({ agent }: { agent: Agent }) => {
                        try {
                            await agent.session('./agents/x.js');
                        } catch (error) {
                            thrown = error;
                        }
                    },
                } as LumpJsConfig,
            });
            expect(run.success, run.success ? '' : run.data.message).toBe(true);
            expect(thrown).toBeInstanceOf(Error);
            expect((thrown as Error).message).toBe(AGENT_COMMAND_FILE_PATH);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });
});
