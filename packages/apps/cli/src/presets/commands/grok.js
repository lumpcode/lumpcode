// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { randomUUID } from 'node:crypto';

import { resolveAgentPermissions } from './utils/resolveAgentPermissions.js';
import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { resolveGrokArgs } from './utils/resolveGrokArgs.js';
import {
    initialPresetChatRunState,
    resolvePresetChatSession,
} from './utils/resolvePresetChatSession.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentGrokEvent } from './utils/presentGrokLine.js';

/** Grok Build (`grok`), the successor of the Cursor CLI. Lumpcode picks the session id. */
export const createSession = async () => randomUUID();

export const command = (async ({
    prompt,
    sessionId,
    stepVariables = {},
    contextRunState,
    stepIndex,
    lumpVariables = {},
    workspacePath,
}) => {
    const model = stepVariables.model ?? lumpVariables.model;

    const trimmedPrompt = (prompt ?? '').trim();
    const chatId = sessionId ?? await resolvePresetChatSession({
        prompt: trimmedPrompt,
        contextRunState,
        setupStateKey: 'grokSetup',
        stepIndex,
        stepVariables,
        createChatId: randomUUID,
    });
    if (chatId == null) return null;

    const agentPermissions = resolveAgentPermissions({ lumpVariables, stepVariables });
    const extraArgs = resolvePresetExtraArgs({ lumpVariables, stepVariables });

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
            '--session-id',
            chatId,
            ...resolveGrokArgs({ agentPermissions, model }),
            ...extraArgs,
        ],
    };
});

export const setup = (({}) => {
    const setupChatIdStr = randomUUID();

    return {
        ...initialPresetChatRunState(setupChatIdStr),
        sessionId: setupChatIdStr,
    };
});

export const teardown = ((() => {
    return;
}));

export const presentOutput = () => createNdjsonPresenter(presentGrokEvent);
