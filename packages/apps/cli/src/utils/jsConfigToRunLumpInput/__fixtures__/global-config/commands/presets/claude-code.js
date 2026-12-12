// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolveClaudeCodeArgs } from './utils/resolveClaudeCodeArgs.js';

export const command = (async ({ prompt, sessionId, model, options = {} }) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const permissionArgs = resolveClaudeCodeArgs({ agentPermissions, model });

    return {
        executable: 'claude',
        args: [
            '-p',
            trimmedPrompt,
            '--session-id',
            sessionId,
            ...permissionArgs,
        ],
    };
});

export const setup = (({}) => {
    return { sessionId: randomUUID() };
});

export const teardown = ((() => {
    return;
}));
