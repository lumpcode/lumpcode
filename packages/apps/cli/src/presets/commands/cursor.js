// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveCursorConfigDir } from './utils/resolveCursorConfigDir.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentCursorEvent } from './utils/presentCursorLine.js';

const execAsync = promisify(exec);

async function createChatId() {
    try {
        const { stdout, stderr } = await execAsync('cursor-agent create-chat');
        const chatId = (stdout || stderr || '').trim();
        if (!chatId) {
            throw new Error('Failed to create chat: no chat ID returned');
        }
        return chatId;
    } catch (error) {
        throw new Error(`Failed to create chat: ${error}`);
    }
}

export const createSession = async () => createChatId();

export const command = (async ({
    prompt,
    sessionId,
    model: inputModel,
    extraArgs,
    options = {},
    projectRoot,
    workspacePath,
}) => {
    const model = inputModel ?? 'auto';
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });
    const configDir = resolveCursorConfigDir({ agentPermissions, projectRoot });

    return {
        executable: 'cursor-agent',
        ...(configDir != null ? { env: { CURSOR_CONFIG_DIR: configDir } } : {}),
        args: [
            '-p',
            trimmedPrompt,
            '--output-format',
            'stream-json',
            '--force',
            '--trust',
            '--workspace',
            workspacePath,
            '--sandbox',
            'enabled',
            '--model',
            model,
            '--resume',
            sessionId,
            ...presetExtraArgs,
        ],
    };
});

export const setup = (async ({}) => {
    return { sessionId: await createChatId() };
});

export const teardown = ((() => {
    return;
}));

export const presentOutput = () => createNdjsonPresenter(presentCursorEvent);
