import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import * as antigravity from './antigravity.js';
import * as claudeCode from './claude-code.js';
import * as codex from './codex.js';
import * as copilot from './copilot.js';
import * as grok from './grok.js';
import * as opencode from './opencode.js';
import { rejectCommandLifecycleExports } from '../../utils/rejectCommandLifecycleExports';

vi.mock('./utils/createAntigravitySession.js', () => ({
    createAntigravitySession: async () => 'antigravity-chat',
}));
vi.mock('./utils/createCodexSession.js', () => ({
    createCodexSession: async () => 'codex-chat',
}));

vi.mock('./utils/createOpenCodeSession.js', () => ({
    createOpenCodeSession: async () => 'opencode-chat',
}));

const prompt = 'do the work';
const givenSession = 'given-session';
const workspacePath = '/workspace';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Settings = { model?: string; extraArgs?: string[]; options?: Record<string, unknown> };

const full = { model: 'm1', extraArgs: ['--extra'] };

const presets = [
    {
        name: 'grok',
        mod: grok,
        executable: 'grok',
        createdId: UUID,
        args(id: string) {
            return [
                '--no-auto-update', '-p', prompt, '--output-format', 'streaming-json',
                '--always-approve', '--cwd', workspacePath, '--session-id', id,
            ];
        },
        permissions: { sandbox: 'strict', allowedTools: ['Read'] },
        full(id: string) {
            return {
                executable: 'grok',
                args: [
                    '--no-auto-update', '-p', prompt, '--output-format', 'streaming-json',
                    '--always-approve', '--cwd', workspacePath, '--session-id', id,
                    '--model', 'm1', '--sandbox', 'strict', '--allowedTools', 'Read', '--extra',
                ],
            };
        },
    },
    {
        name: 'copilot',
        mod: copilot,
        executable: 'copilot',
        createdId: UUID,
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'json', '--no-ask-user', '--allow-all-tools',
                '--deny-tool=shell(git commit)', '--deny-tool=shell(git push)',
                '--model', 'auto', '--session-id', id,
            ];
        },
        permissions: { writablePaths: ['src/**'], denyShell: ['shell(rm)'] },
        full(id: string) {
            return {
                executable: 'copilot',
                args: [
                    '-p', prompt, '--output-format', 'json', '--no-ask-user',
                    '--allow-tool=read', '--allow-tool=write(src/**)', '--allow-tool=shell(*)',
                    '--deny-tool=shell(git commit)', '--deny-tool=shell(git push)', '--deny-tool=shell(rm)',
                    '--model', 'm1', '--session-id', id, '--extra',
                ],
            };
        },
    },
    {
        name: 'claude-code',
        mod: claudeCode,
        executable: 'claude',
        createdId: UUID,
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'stream-json', '--verbose',
                '--session-id', id, '--permission-mode', 'acceptEdits',
                '--disallowedTools', 'Bash(git commit *)', '--disallowedTools', 'Bash(git push *)',
            ];
        },
        permissions: { permissionMode: 'plan', allowedTools: ['Read'] },
        full(id: string) {
            return {
                executable: 'claude',
                args: [
                    '-p', prompt, '--output-format', 'stream-json', '--verbose',
                    '--session-id', id, '--permission-mode', 'plan', '--model', 'm1',
                    '--disallowedTools', 'Bash(git commit *)', '--disallowedTools', 'Bash(git push *)',
                    '--allowedTools', 'Read', '--extra',
                ],
            };
        },
    },
    {
        name: 'opencode',
        mod: opencode,
        executable: 'opencode',
        createdId: 'opencode-chat',
        args(id: string) {
            return ['run', '--format', 'json', prompt, '-s', id, '--auto'];
        },
        permissions: { agent: 'build' },
        full(id: string) {
            return {
                executable: 'opencode',
                args: ['run', '--format', 'json', prompt, '-s', id, '-m', 'm1', '--auto', '--agent', 'build', '--extra'],
            };
        },
    },
    {
        name: 'codex',
        mod: codex,
        executable: 'codex',
        createdId: 'codex-chat',
        args(id: string) {
            return ['exec', '--json', '--sandbox', 'workspace-write', 'resume', id, prompt];
        },
        permissions: { sandbox: 'read-only' },
        full(id: string) {
            return {
                executable: 'codex',
                args: [
                    'exec', '--json', '--sandbox', 'read-only', '--model', 'm1', '--extra',
                    'resume', id, prompt,
                ],
            };
        },
    },
    {
        name: 'antigravity',
        mod: antigravity,
        executable: 'agy',
        createdId: 'antigravity-chat',
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'stream-json', '--conversation', id,
                '--mode', 'accept-edits', '--sandbox',
                '--settings', '{"toolPermission":"proceed-in-sandbox","permissions":{"deny":["command(git commit)","command(git push)"]}}',
            ];
        },
        permissions: { mode: 'plan', deny: ['write_file(.env)'] },
        full(id: string) {
            return {
                executable: 'agy',
                args: [
                    '-p', prompt, '--output-format', 'stream-json', '--conversation', id,
                    '--mode', 'plan', '--model', 'm1', '--sandbox',
                    '--settings', '{"toolPermission":"proceed-in-sandbox","permissions":{"deny":["command(git commit)","command(git push)","write_file(.env)"]}}',
                    '--extra',
                ],
            };
        },
    },
] as const;

type Preset = (typeof presets)[number];

function callCommand(preset: Preset, input: Settings & { sessionId: string; prompt?: string }) {
    return preset.mod.command({
        prompt: input.prompt ?? prompt,
        sessionId: input.sessionId,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.extraArgs !== undefined ? { extraArgs: input.extraArgs } : {}),
        options: input.options ?? {},
        context: { name: 'ctx', variables: {} },
        lumpVariables: {},
        workspacePath,
        projectRoot: '/project',
    });
}

describe('preset command sessions', () => {
    it.each(presets)('$name uses the given sessionId as the chat id', async (preset) => {
        const result = await callCommand(preset, { sessionId: givenSession });
        expect(result).toEqual({
            executable: preset.executable,
            args: preset.args(givenSession),
        });
    });

    it.each(presets)('$name createSession returns a new chat id', async (preset) => {
        const createSession = (preset.mod as { createSession?: (input: {
            lumpVariables: object;
            model?: string;
            workspacePath: string;
        }) => Promise<string> }).createSession;
        expect(createSession).toEqual(expect.any(Function));
        const id = await createSession!({
            lumpVariables: {},
            model: 'auto',
            workspacePath,
        });
        if (preset.createdId instanceof RegExp) {
            expect(id).toMatch(preset.createdId);
        } else {
            expect(id).toBe(preset.createdId);
        }
    });
});

describe('preset command input', () => {
    it.each(presets)('$name builds today\'s descriptor from sessionId, model, extraArgs and options', async (preset) => {
        const result = await callCommand(preset, {
            sessionId: givenSession,
            ...full,
            options: { permissions: preset.permissions, outputDetail: 'quiet' },
        });
        expect(result).toEqual(preset.full(givenSession));
    });

    it.each(presets)('$name reads model, extraArgs and permissions from its input, not lumpVariables', async (preset) => {
        const result = await preset.mod.command({
            prompt,
            sessionId: givenSession,
            options: {},
            context: { name: 'ctx', variables: {} },
            lumpVariables: { model: 'lump-model', extraArgs: ['--lump'], agentPermissions: preset.permissions },
            workspacePath,
            projectRoot: '/project',
        });
        expect(result).toEqual({
            executable: preset.executable,
            args: preset.args(givenSession),
        });
    });

    it.each(presets)('$name returns null for a whitespace-only prompt', async (preset) => {
        expect(await callCommand(preset, { sessionId: givenSession, prompt: '  \n ' })).toBeNull();
    });
});

describe('preset command modules', () => {
    it.each(presets)('$name passes the setup / teardown export check and exports createSession', (preset) => {
        expect(rejectCommandLifecycleExports({ module: preset.mod, name: preset.name })).toEqual({
            success: true,
            data: undefined,
        });
        expect(preset.mod).toMatchObject({ command: expect.any(Function), createSession: expect.any(Function) });
    });
});

describe('claude-code session exports', () => {
    it('finds a written session, deletes it with its folder, and resolves for an unknown id', async () => {
        const configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
        vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
        try {
            const sessionId = '5b6a2f0e-2222-4c2d-9e3f-000000000001';
            const projectDir = join(configDir, 'projects', '-workspace');
            await mkdir(join(projectDir, sessionId), { recursive: true });
            await writeFile(join(projectDir, `${sessionId}.jsonl`), '{}\n');
            await writeFile(join(projectDir, 'other.jsonl'), '{}\n');
            const ref = { sessionId, workspacePath };

            expect(await claudeCode.sessionExists(ref)).toBe(true);
            await claudeCode.deleteSession(ref);
            expect(await claudeCode.sessionExists(ref)).toBe(false);
            expect(await readdir(projectDir)).toEqual(['other.jsonl']);

            await expect(claudeCode.deleteSession({ sessionId: 'unknown-id', workspacePath })).resolves.toBeUndefined();
        } finally {
            vi.unstubAllEnvs();
            await rm(configDir, { recursive: true, force: true });
        }
    });
});
