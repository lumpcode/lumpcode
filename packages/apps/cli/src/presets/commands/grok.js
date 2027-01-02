// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveGrokArgs } from './utils/resolveGrokArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
import { createGrokEventPresenter } from './utils/presentGrokLine.js';
import { grokSessionExists } from './utils/grokSessionExists.js';
import { deleteGrokSession } from './utils/deleteGrokSession.js';

/** Grok Build (`grok`), the successor of the Cursor CLI. Lumpcode picks the session id. */
export const createSession = async () => randomUUID();

export const sessionExists = ({ sessionId }) => grokSessionExists(sessionId);

export const deleteSession = ({ sessionId }) => deleteGrokSession(sessionId);

export const command = (async ({
    prompt,
    sessionId,
    model,
    extraArgs,
    options = {},
    answerSchema,
    workspacePath,
}) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });

    return {
        executable: 'grok',
        args: [
            '--no-auto-update',
            '-p',
            trimmedPrompt,
            '--output-format',
            'streaming-json',
            '--always-approve',
            '--cwd',
            workspacePath,
            // The first prompt of a session creates it; the next ones resume it.
            (await grokSessionExists(sessionId)) ? '--resume' : '--session-id',
            sessionId,
            ...resolveGrokArgs({ agentPermissions, model }),
            ...(answerSchema !== undefined ? ['--json-schema', JSON.stringify(answerSchema)] : []),
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(createGrokEventPresenter());

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let text = '';
    for (const event of events) {
        if (event.type === 'tool_call') text = '';
        else if (event.type === 'text' && typeof event.data === 'string') text += event.data;
    }
    return text;
};
