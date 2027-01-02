// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveClaudeCodeArgs } from './utils/resolveClaudeCodeArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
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
    answerSchema,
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
            ...(answerSchema !== undefined ? ['--json-schema', JSON.stringify(answerSchema)] : []),
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentClaudeCodeEvent);

function assistantText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return undefined;
    let parts;
    for (const block of content) {
        if (block?.type === 'tool_use') parts = [];
        else if (block?.type === 'text' && typeof block.text === 'string') (parts ??= []).push(block.text);
    }
    return parts?.join('');
}

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let result;
    let text = '';
    for (const event of events) {
        // --json-schema puts the validated answer in structured_output; result stays the prose.
        if (event.type === 'result' && event.structured_output !== undefined) result = JSON.stringify(event.structured_output);
        else if (event.type === 'result' && typeof event.result === 'string') result = event.result;
        if (event.type !== 'assistant') continue;
        const messageText = assistantText(event.message?.content);
        if (messageText !== undefined) text = messageText;
    }
    return result ?? text;
};
