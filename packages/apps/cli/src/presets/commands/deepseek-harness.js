// PRESET COMMAND : DO NOT MODIFY THIS FILE

import { resolvePresetExtraArgs } from './utils/resolvePresetExtraArgs.js';
import { createDshSession } from './utils/createDshSession.js';
import { resolveDshArgs } from './utils/resolveDshArgs.js';
import { createNdjsonPresenter } from './utils/presentNdjson.js';
import { presentDshEvent } from './utils/presentDshLine.js';
import { dshSessionExists, deleteDshSession } from './utils/dshSession.js';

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
}) => {
    const trimmedPrompt = (prompt ?? '').trim();
    if (!trimmedPrompt) return null;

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
            trimmedPrompt,
        ],
    };
});

export const presentOutput = () => createNdjsonPresenter(presentDshEvent);
