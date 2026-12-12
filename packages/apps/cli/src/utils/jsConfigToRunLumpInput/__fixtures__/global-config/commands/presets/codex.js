// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { createCodexSession } from './utils/createCodexSession.js';
import { resolveCodexArgs } from './utils/resolveCodexArgs.js';

export const command = (async ({ prompt, sessionId, model, options = {} }) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const optionArgs = resolveCodexArgs({ agentPermissions, model });

    return {
        executable: 'codex',
        args: [
            'exec',
            ...optionArgs,
            'resume',
            sessionId,
            trimmedPrompt,
        ],
    };
});

export const setup = (async ({ lumpVariables = {} }) => {
    const setupChatIdStr = await createCodexSession({
        model: lumpVariables.model,
    });

    return { sessionId: setupChatIdStr };
});

export const teardown = ((() => {
    return;
}));
