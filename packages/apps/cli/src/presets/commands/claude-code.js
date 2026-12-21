// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveClaudeCodeArgs } from './utils/resolveClaudeCodeArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentClaudeCodeEvent } from './utils/presentClaudeCodeLine.js';
import { claudeCodeSessionExists } from './utils/claudeCodeSessionExists.js';
import { deleteClaudeCodeSession } from './utils/deleteClaudeCodeSession.js';

export const createSession = async () => randomUUID();

export const sessionExists = ({ sessionId }) => claudeCodeSessionExists(sessionId);

export const deleteSession = ({ sessionId }) => deleteClaudeCodeSession(sessionId);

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
    const permissionArgs = resolveClaudeCodeArgs({ agentPermissions, model });

    return {
        executable: 'claude',
        args: [
            '-p',
            trimmedPrompt,
            '--output-format',
            'stream-json',
            '--verbose',
            // The first prompt of a session creates it; the next ones resume it.
            (await claudeCodeSessionExists(sessionId)) ? '--resume' : '--session-id',
            sessionId,
            ...permissionArgs,
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentClaudeCodeEvent);
