// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveCopilotToolArgs } from './utils/resolveCopilotToolArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentCopilotEvent } from './utils/presentCopilotLine.js';

export const createSession = async () => randomUUID();

export const command = (async ({
    prompt,
    sessionId,
    model: inputModel,
    extraArgs,
    options = {},
}) => {
    const model = inputModel ?? 'auto';
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });
    const permissionArgs = resolveCopilotToolArgs({ agentPermissions });

    return {
        executable: 'copilot',
        args: [
            '-p',
            trimmedPrompt,
            '--output-format',
            'json',
            '--no-ask-user',
            ...permissionArgs,
            '--model',
            model,
            '--session-id',
            sessionId,
            ...presetExtraArgs,
        ],
    };
});

export const setup = (({}) => {
    return { sessionId: randomUUID() };
});

export const teardown = ((() => {
    return;
}));

export const presentOutput = () => createNdjsonPresenter(presentCopilotEvent);
