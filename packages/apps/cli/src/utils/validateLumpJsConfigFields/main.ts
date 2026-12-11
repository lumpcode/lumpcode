import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';

export const MIGRATE_0_12_DOCS_URL = 'https://www.lumpcode.com/docs/reference/migrate-0-12';

export const WORKFLOW_REQUIRED = 'workflow is required.';

/** Fields removed in 0.12.0: ignored, with one warning each. */
export const REMOVED_FIELD_MESSAGES = {
    steps: `steps was removed in 0.12.0 and is ignored: write the lump's work as workflow. See ${MIGRATE_0_12_DOCS_URL}`,
    prompt: `prompt was removed in 0.12.0 and is ignored: call agent.prompt() inside workflow. See ${MIGRATE_0_12_DOCS_URL}`,
    registerCommands: 'registerCommands was removed in 0.12.0 and is ignored: presets and command modules load on first use. Delete it.',
} as const;

type RemovedField = keyof typeof REMOVED_FIELD_MESSAGES;

/** Removed fields already warned in this process, keyed by config folder, lump and field. */
const warnedRemovedFields = new Set<string>();

/** Test-only: forget which removed fields were warned. */
export function resetRemovedFieldWarnings(): void {
    warnedRemovedFields.clear();
}

/**
 * Warns once per removed field and lump per process (when a logger is given),
 * strips the removed fields, and fails when `workflow` is missing.
 */
export function validateLumpJsConfigFields(input: {
    config: LumpJsConfig;
    lumpName: string;
    localConfigFolderPath: string;
    logger?: Logger;
}): Success<LumpJsConfig> | Failure<string> {
    const { lumpName, localConfigFolderPath, logger } = input;
    const config = { ...input.config } as LumpJsConfig & Partial<Record<RemovedField, unknown>>;

    for (const field of Object.keys(REMOVED_FIELD_MESSAGES) as RemovedField[]) {
        if (config[field] === undefined) continue;
        delete config[field];
        if (logger === undefined) continue;
        const key = `${localConfigFolderPath}\0${lumpName}\0${field}`;
        if (warnedRemovedFields.has(key)) continue;
        warnedRemovedFields.add(key);
        logger.warn(REMOVED_FIELD_MESSAGES[field]);
    }

    if (config.workflow === undefined) {
        return failure(WORKFLOW_REQUIRED);
    }
    return success(config);
}
