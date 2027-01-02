// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createDshSession } from './utils/createDshSession.js';
import { resolveDshArgs } from './utils/resolveDshArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
import { presentDshEvent } from './utils/presentDshLine.js';
import { dshSessionExists, deleteDshSession } from './utils/dshSession.js';
import { appendAnswerSchemaPrompt } from './utils/appendAnswerSchemaPrompt.js';

/**
 * DeepSeek Harness (`dsh`), one-shot headless profile. The model comes from the dsh profile:
 * headless has no `--model` flag, so `model` is ignored.
 */
export const createSession = async ({ workspacePath } = {}) => createDshSession({ workspacePath });

export const sessionExists = ({ sessionId, workspacePath } = {}) => dshSessionExists({ sessionId, workspacePath });

export const deleteSession = ({ sessionId, workspacePath } = {}) => deleteDshSession({ sessionId, workspacePath });

export const command = (async ({
    prompt,
    sessionId,
    extraArgs,
    options = {},
    answerSchema,
}) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;
    const promptText = appendAnswerSchemaPrompt(trimmedPrompt, answerSchema);

    const agentPermissions = options.permissions ?? {};
    const presetExtraArgs = resolvePresetExtraArgs({ extraArgs });

    return {
        executable: 'dsh',
        args: [
            'headless',
            '--json',
            '--session-id',
            sessionId,
            ...resolveDshArgs({ agentPermissions }),
            ...presetExtraArgs,
            // Ends option parsing, so a prompt starting with `-` stays task text.
            '--',
            promptText,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentDshEvent);

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let final;
    let text = '';
    for (const event of events) {
        if (event.type === 'final' && typeof event.text === 'string') final = event.text;
        else if (event.type === 'tool_call') text = '';
        else if (event.type === 'text' && typeof event.text === 'string') text = event.text;
    }
    return final ?? text;
};
