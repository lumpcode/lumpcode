// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createOpenCodeSession } from './utils/createOpenCodeSession.js';
import { resolveOpenCodeArgs } from './utils/resolveOpenCodeArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
import { presentOpenCodeEvent } from './utils/presentOpenCodeLine.js';
import { openCodeSessionExists, deleteOpenCodeSession } from './utils/openCodeSession.js';
import { appendAnswerSchemaPrompt } from './utils/appendAnswerSchemaPrompt.js';

export const createSession = async ({ model, workspacePath } = {}) =>
    createOpenCodeSession({ model, workspacePath });

export const sessionExists = ({ sessionId }) => openCodeSessionExists(sessionId);

export const deleteSession = ({ sessionId }) => deleteOpenCodeSession(sessionId);

export const command = (async ({
    prompt,
    sessionId,
    model,
    extraArgs,
    options = {},
    answerSchema,
}) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;
    const promptText = appendAnswerSchemaPrompt(trimmedPrompt, answerSchema);

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });
    const optionArgs = resolveOpenCodeArgs({ agentPermissions, model });

    return {
        executable: 'opencode',
        args: [
            'run',
            '--format',
            'json',
            promptText,
            '-s',
            sessionId,
            ...optionArgs,
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentOpenCodeEvent);

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let text = '';
    for (const event of events) {
        if (event.type === 'tool_use') text = '';
        else if (event.type === 'text' && typeof event.part?.text === 'string') text += event.part.text;
    }
    return text;
};
