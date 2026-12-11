import { describe, expect, it, vi } from 'vitest';

import * as claudeCode from './claude-code.js';
import * as codex from './codex.js';
import * as copilot from './copilot.js';
import * as cursor from './cursor.js';
import * as grok from './grok.js';
import * as opencode from './opencode.js';

vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return {
        ...actual,
        exec: (
            command: string,
            callback: (error: null, result: { stdout: string; stderr: string }) => void,
        ) => {
            const stdout = command === 'cursor-agent create-chat' ? 'cursor-chat\n' : '';
            callback(null, { stdout, stderr: '' });
            return { stdin: { end() { /* cursor create-chat mock */ } } };
        },
    };
});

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
        name: 'cursor',
        mod: cursor,
        executable: 'cursor-agent',
        createdId: 'cursor-chat',
        args(id: string) {
            return [
                '-p', prompt, '--output-format', 'stream-json', '--force', '--trust',
                '--workspace', workspacePath, '--sandbox', 'enabled', '--model', 'auto',
                '--resume', id,
            ];
        },
        permissions: { cursorConfigDir: 'cursor-config' },
        full(id: string) {
            return {
                executable: 'cursor-agent',
                env: { CURSOR_CONFIG_DIR: '/project/cursor-config' },
                args: [
                    '-p', prompt, '--output-format', 'stream-json', '--force', '--trust',
                    '--workspace', workspacePath, '--sandbox', 'enabled', '--model', 'm1',
                    '--resume', id, '--extra',
                ],
            };
        },
    },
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

// Skipped until the impl stage (agent-command-module / module-type). Unskip; do not rewrite.
describe.skip('preset command input', () => {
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

    it.each(presets)('$name setup returns the chat it created as { sessionId }', async (preset) => {
        const result = await preset.mod.setup({
            contextList: [],
            lumpVariables: {},
            currentContextIndex: 0,
        });

        expect(result).toEqual({ sessionId: expect.any(String) });
        if (preset.createdId instanceof RegExp) {
            expect(result?.sessionId).toMatch(preset.createdId);
        } else {
            expect(result?.sessionId).toBe(preset.createdId);
        }
    });
});
