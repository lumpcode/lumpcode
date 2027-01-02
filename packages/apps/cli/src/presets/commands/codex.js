// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createCodexSession } from './utils/createCodexSession.js';
import { resolveCodexArgs } from './utils/resolveCodexArgs.js';
import { createNdjsonPresenter, parseNdjsonEvents } from './utils/presentNdjson.js';
import { presentCodexEvent } from './utils/presentCodexLine.js';
import { codexSessionExists, deleteCodexSession } from './utils/codexSession.js';

export const createSession = async ({ model, workspacePath } = {}) =>
    createCodexSession({ model, workspacePath });

export const sessionExists = ({ sessionId }) => codexSessionExists(sessionId);

export const deleteSession = ({ sessionId }) => deleteCodexSession(sessionId);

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
    const optionArgs = resolveCodexArgs({ agentPermissions, model });
    // Codex reads --output-schema from a file: one per call, removed once the process settles.
    const schemaPath = answerSchema !== undefined ? join(tmpdir(), `lumpcode-codex-schema-${randomUUID()}.json`) : undefined;
    if (schemaPath !== undefined) await writeFile(schemaPath, JSON.stringify(answerSchema));

    return {
        executable: 'codex',
        args: [
            'exec',
            ...optionArgs,
            ...presetExtraArgs,
            ...(schemaPath !== undefined ? ['--output-schema', schemaPath] : []),
            'resume',
            sessionId,
            trimmedPrompt,
        ],
        ...(schemaPath !== undefined ? { cleanup: () => rm(schemaPath, { force: true }) } : {}),
    };
});

export const presentOutput = () => createNdjsonPresenter(presentCodexEvent);

const TOOL_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call']);

export const extractAnswer = ({ stdout }) => {
    const events = parseNdjsonEvents(stdout);
    if (!events) return undefined;
    let text = '';
    for (const event of events) {
        const item = event.item;
        if (!item || typeof item !== 'object') continue;
        if (TOOL_ITEMS.has(item.type)) text = '';
        else if (event.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') {
            text = item.text;
        }
    }
    return text;
};
