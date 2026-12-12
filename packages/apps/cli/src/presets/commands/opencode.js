// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createOpenCodeSession } from './utils/createOpenCodeSession.js';
import { resolveOpenCodeArgs } from './utils/resolveOpenCodeArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentOpenCodeEvent } from './utils/presentOpenCodeLine.js';

export const createSession = async ({ model } = {}) => createOpenCodeSession({ model });

export const command = (async ({
    prompt,
    sessionId,
    model,
    extraArgs,
    options = {},
}) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });
    const optionArgs = resolveOpenCodeArgs({ agentPermissions, model });

    return {
        executable: 'opencode',
        args: [
            'run',
            '--format',
            'json',
            trimmedPrompt,
            '-s',
            sessionId,
            ...optionArgs,
            ...presetExtraArgs,
        ],
    };
});

export const setup = (async ({ lumpVariables = {} }) => {
    const sessionId = await createOpenCodeSession({ model: lumpVariables.model });
    return { sessionId };
});

export const teardown = ((() => {
    return;
}));

export const presentOutput = () => createNdjsonPresenter(presentOpenCodeEvent);
