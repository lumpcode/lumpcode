// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveCopilotToolArgs } from './utils/resolveCopilotToolArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
import { copilotText, presentCopilotEvent } from './utils/presentCopilotLine.js';
import { copilotSessionExists, deleteCopilotSession } from './utils/copilotSession.js';
import { appendAnswerSchemaPrompt } from './utils/appendAnswerSchemaPrompt.js';

export const createSession = async () => randomUUID();

export const sessionExists = ({ sessionId }) => copilotSessionExists(sessionId);

export const deleteSession = ({ sessionId }) => deleteCopilotSession(sessionId);

export const command = (async ({
    prompt,
    sessionId,
    model: inputModel,
    extraArgs,
    options = {},
    answerSchema,
}) => {
    const model = inputModel ?? 'auto';
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;
    const promptText = appendAnswerSchemaPrompt(trimmedPrompt, answerSchema);

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });
    const permissionArgs = resolveCopilotToolArgs({ agentPermissions });

    return {
        executable: 'copilot',
        args: [
            '-p',
            promptText,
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

export const presentOutput = () => createNdjsonPresenter(presentCopilotEvent);

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let message;
    let deltas = '';
    for (const event of events) {
        if (event.type === 'tool.execution_start') {
            message = undefined;
            deltas = '';
        } else if (event.type === 'assistant.message') message = copilotText(event.data);
        else if (event.type === 'assistant.message_delta') deltas += copilotText(event.data);
    }
    return message ?? deltas;
};
