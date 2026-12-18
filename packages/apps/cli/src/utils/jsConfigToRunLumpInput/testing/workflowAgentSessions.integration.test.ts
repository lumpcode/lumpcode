import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { runLump, success, type Agent } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../types';
import { createTempTestDirs, initLocalGitRepo, removeTempTestDirs } from '../..';
import { jsConfigToRunLumpInput } from '../main';
import { lumpHistoryFilePath } from '../../lumpHistoryFilePath';
import { noopLogger } from '../../noopLogger';
import { MIGRATE_0_12_DOCS_URL } from '../../validateLumpJsConfigFields';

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

describe('workflow agent sessions', () => {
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
                command: 'alpha',
                getContextListFn: () => [{ name: 'ctx', variables: {} }],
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
                command: 'tiered',
                lumpVariables: { agentPermissions: { mode: 'lump' } },
                getContextListFn: () => [{ name: 'ctx', variables: {} }],
                workflow: async ({ agent }: { agent: Agent }) => {
                    await agent.prompt('via-default');
                    const session = await agent.session('tiered', { options: { tier: 'session' } });
                    await session.prompt('session-tier');
                    await session.prompt('call-tier', { options: { tier: 'call' } });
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
            ]);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    // remove-lifecycle-hooks: unskip in the impl stage.
    it.skip('fails the load when the default command module still exports setup, naming createSession', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-agent-lifecycle-', remote: false });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        try {
            initLocalGitRepo({ cwd: projectRoot });
            const commandsDir = path.join(localConfigFolderPath, 'commands');
            await mkdir(commandsDir, { recursive: true });
            await writeFile(path.join(commandsDir, 'old.ts'), lifecycleModuleSource());

            const resolved = await jsConfigToRunLumpInput({
                config: {
                    command: 'old',
                    getContextListFn: () => [{ name: 'ctx', variables: {} }],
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
});
