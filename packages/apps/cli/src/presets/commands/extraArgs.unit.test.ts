import { describe, expect, it } from 'vitest';

import { command as antigravity } from './antigravity.js';
import { command as claudeCode } from './claude-code.js';
import { command as codex } from './codex.js';
import { command as copilot } from './copilot.js';
import { command as deepseekHarness } from './deepseek-harness.js';
import { command as grok } from './grok.js';
import { command as opencode } from './opencode.js';

const prompt = 'do the work';
const chatId = 'chat-1';
const workspacePath = '/workspace';

const presets = [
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
    {
        name: 'antigravity',
        command: antigravity,
        executable: 'agy',
        args: [
            '-p',
            prompt,
            '--output-format',
            'stream-json',
            '--conversation',
            chatId,
            '--mode',
            'accept-edits',
            '--sandbox',
            '--settings',
            '{"toolPermission":"proceed-in-sandbox","permissions":{"deny":["command(git commit)","command(git push)"]}}',
        ],
    },
    {
        name: 'deepseek-harness',
        command: deepseekHarness,
        executable: 'dsh',
        args: [
            'headless',
            '--json',
            '--session-id',
            chatId,
            '--permission-mode',
            'workspace-write',
            '--approval-policy',
            'never',
            '--',
            prompt,
        ],
    },
] as const;

function argsWithExtra(name: string, baseline: readonly string[], extra: string[]) {
    if (name === 'codex') {
        const resumeAt = baseline.indexOf('resume');
        return [...baseline.slice(0, resumeAt), ...extra, ...baseline.slice(resumeAt)];
    }
    if (name === 'deepseek-harness') {
        const endOfOptions = baseline.indexOf('--');
        return [...baseline.slice(0, endOfOptions), ...extra, ...baseline.slice(endOfOptions)];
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

describe('preset extraArgs from the command input', () => {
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
        if (preset.name === 'deepseek-harness') {
            expect(args.indexOf('v')).toBeLessThan(args.indexOf('--'));
            expect(args.at(-1)).toBe(prompt);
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
