// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createAntigravitySession } from './utils/createAntigravitySession.js';
import { resolveAntigravityArgs } from './utils/resolveAntigravityArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentAntigravityEvent } from './utils/presentAntigravityLine.js';
import { antigravitySessionExists, deleteAntigravitySession } from './utils/antigravitySession.js';

export const createSession = async ({ model, workspacePath } = {}) =>
    createAntigravitySession({ model, workspacePath });

export const sessionExists = ({ sessionId, workspacePath }) => antigravitySessionExists({ sessionId, workspacePath });

export const deleteSession = ({ sessionId, workspacePath }) => deleteAntigravitySession({ sessionId, workspacePath });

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
    const optionArgs = resolveAntigravityArgs({ agentPermissions, model });

    return {
        executable: 'agy',
        args: [
            '-p',
            trimmedPrompt,
            '--output-format',
            'stream-json',
            '--conversation',
            sessionId,
            ...optionArgs,
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentAntigravityEvent);
