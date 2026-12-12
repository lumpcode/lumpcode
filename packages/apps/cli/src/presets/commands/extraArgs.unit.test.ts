import { describe, expect, it } from 'vitest';

import { command as claudeCode } from './claude-code.js';
import { command as codex } from './codex.js';
import { command as copilot } from './copilot.js';
import { command as cursor } from './cursor.js';
import { command as grok } from './grok.js';
import { command as opencode } from './opencode.js';

const prompt = 'do the work';
const chatId = 'chat-1';
const workspacePath = '/workspace';

const presets = [
    {
        name: 'cursor',
        command: cursor,
        executable: 'cursor-agent',
        args: [
            '-p',
            prompt,
            '--output-format',
            'stream-json',
            '--force',
            '--trust',
            '--workspace',
            workspacePath,
            '--sandbox',
            'enabled',
            '--model',
            'auto',
            '--resume',
            chatId,
        ],
    },
    {
        name: 'grok',
        command: grok,
        executable: 'grok',
        args: [
            '--no-auto-update',
            '-p',
            prompt,
            '--output-format',
            'streaming-json',
            '--always-approve',
            '--cwd',
            workspacePath,
            '--session-id',
            chatId,
        ],
    },
    {
        name: 'copilot',
        command: copilot,
        executable: 'copilot',
        args: [
            '-p',
            prompt,
            '--output-format',
            'json',
            '--no-ask-user',
            '--allow-all-tools',
            '--deny-tool=shell(git commit)',
            '--deny-tool=shell(git push)',
            '--model',
            'auto',
            '--session-id',
            chatId,
        ],
    },
    {
        name: 'claude-code',
        command: claudeCode,
        executable: 'claude',
        args: [
            '-p',
            prompt,
            '--output-format',
            'stream-json',
            '--verbose',
            '--session-id',
            chatId,
            '--permission-mode',
            'acceptEdits',
            '--disallowedTools',
            'Bash(git commit *)',
            '--disallowedTools',
            'Bash(git push *)',
        ],
    },
    {
        name: 'opencode',
        command: opencode,
        executable: 'opencode',
        args: [
            'run',
            '--format',
            'json',
            prompt,
            '-s',
            chatId,
            '--auto',
        ],
    },
    {
        name: 'codex',
        command: codex,
        executable: 'codex',
        args: [
            'exec',
            '--json',
            '--sandbox',
            'workspace-write',
            'resume',
            chatId,
            prompt,
        ],
    },
] as const;

function argsWithExtra(name: string, baseline: readonly string[], extra: string[]) {
    if (name === 'codex') {
        const resumeAt = baseline.indexOf('resume');
        return [...baseline.slice(0, resumeAt), ...extra, ...baseline.slice(resumeAt)];
    }
    return [...baseline, ...extra];
}

function callCommand(
    command: (typeof presets)[number]['command'],
    input: { extraArgs?: unknown; lumpVariables?: object } = {},
) {
    return command({
        prompt,
        sessionId: chatId,
        ...(input.extraArgs !== undefined ? { extraArgs: input.extraArgs as string[] } : {}),
        options: {},
        context: { name: 'ctx', variables: {} },
        lumpVariables: input.lumpVariables ?? {},
        workspacePath,
        projectRoot: '/project',
    });
}

describe('preset extraArgs', () => {
    it.each(presets)('$name keeps today\'s argv when extraArgs is unset', async (preset) => {
        const result = await callCommand(preset.command);
        expect(result).toEqual({
            executable: preset.executable,
            args: [...preset.args],
        });
    });
});

// Skipped until the impl stage (agent-command-module / module-type). Unskip; do not rewrite.
describe.skip('preset extraArgs from the command input', () => {
    it.each(presets)('$name places input.extraArgs at the documented position', async (preset) => {
        const extra = ['--flag', 'v'];
        const result = await callCommand(preset.command, { extraArgs: extra });
        const args = argsWithExtra(preset.name, preset.args, extra);
        expect(result).toEqual({
            executable: preset.executable,
            args,
        });
        if (preset.name === 'codex') {
            expect(args.indexOf('--flag')).toBeLessThan(args.indexOf('resume'));
            expect(args.indexOf('v')).toBeLessThan(args.indexOf('resume'));
            expect(args.indexOf('resume')).toBeLessThan(args.indexOf(chatId));
        }
    });

    it.each(presets)('$name uses input.extraArgs, not lumpVariables.extraArgs', async (preset) => {
        const result = await callCommand(preset.command, {
            lumpVariables: { extraArgs: ['--lump', 'a'] },
            extraArgs: ['--call', 'b'],
        });
        expect(result).toEqual({
            executable: preset.executable,
            args: argsWithExtra(preset.name, preset.args, ['--call', 'b']),
        });
    });

    it.each(presets)('$name rejects input.extraArgs that is not a string array', async (preset) => {
        await expect(callCommand(preset.command, { extraArgs: '--flag' })).rejects.toThrow(
            'extraArgs must be an array of strings',
        );
    });
});
