// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createAntigravitySession } from './utils/createAntigravitySession.js';
import { resolveAntigravityArgs } from './utils/resolveAntigravityArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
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
    answerSchema,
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
            ...(answerSchema !== undefined ? ['--json-schema', JSON.stringify(answerSchema)] : []),
            ...presetExtraArgs,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentAntigravityEvent);

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let result;
    let text = '';
    let stepIndex;
    for (const event of events) {
        if (event.event === 'result' && typeof event.result?.response === 'string') result = event.result.response;
        const step = event.event === 'step_update' ? event.step_update : undefined;
        if (!step || typeof step !== 'object') continue;
        if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
            if (step.step_index !== stepIndex) text = '';
            stepIndex = step.step_index;
            text += step.text_delta;
        } else if (step.step_type === 'tool' || step.subagent_info) {
            text = '';
            stepIndex = undefined;
        }
    }
    return result ?? text;
};
