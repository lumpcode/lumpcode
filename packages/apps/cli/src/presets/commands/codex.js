// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createCodexSession } from './utils/createCodexSession.js';
import { resolveCodexArgs } from './utils/resolveCodexArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentCodexEvent } from './utils/presentCodexLine.js';

export const createSession = async ({ model } = {}) => createCodexSession({ model });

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
    const optionArgs = resolveCodexArgs({ agentPermissions, model });

    return {
        executable: 'codex',
        args: [
            'exec',
            ...optionArgs,
            ...presetExtraArgs,
            'resume',
            sessionId,
            trimmedPrompt,
        ],
    };
});

export const setup = (async ({ lumpVariables = {} }) => {
    const sessionId = await createCodexSession({ model: lumpVariables.model });
    return { sessionId };
});

export const teardown = ((() => {
    return;
}));

export const presentOutput = () => createNdjsonPresenter(presentCodexEvent);
