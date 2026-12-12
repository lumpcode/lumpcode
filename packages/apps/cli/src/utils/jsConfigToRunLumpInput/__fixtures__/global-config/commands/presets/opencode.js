// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { createOpenCodeSession } from './utils/createOpenCodeSession.js';
import { resolveOpenCodeArgs } from './utils/resolveOpenCodeArgs.js';

export const command = (async ({ prompt, sessionId, model, options = {} }) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const optionArgs = resolveOpenCodeArgs({ agentPermissions, model });

    return {
        executable: 'opencode',
        args: [
            'run',
            trimmedPrompt,
            '-s',
            sessionId,
            ...optionArgs,
        ],
    };
});

export const setup = (async ({ lumpVariables = {} }) => {
    const setupChatIdStr = await createOpenCodeSession({
        model: lumpVariables.model,
    });

    return { sessionId: setupChatIdStr };
});

export const teardown = ((() => {
    return;
}));
