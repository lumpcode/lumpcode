import { failure, success, type Failure, type Success } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';

export const MIGRATE_0_12_DOCS_URL = 'https://www.lumpcode.com/docs/reference/migrate-0-12';

export const WORKFLOW_REQUIRED = 'workflow is required.';

export const CONTEXTS_REQUIRED = 'contexts is required: a list of contexts or a function returning one.';

/** A lump field removed in 0.12.0 and what replaces it (plain text, lower case, no final period). */
export type RemovedLumpField = { field: string; replacement: string };

/** Fields removed in 0.12.0: present in a lump config, they fail the load. Sibling tickets append theirs. */
export const REMOVED_IN_0_12: readonly RemovedLumpField[] = [
    { field: 'steps', replacement: "write the lump's work as workflow" },
    { field: 'prompt', replacement: 'call agent.prompt() inside workflow' },
    { field: 'registerCommands', replacement: 'delete it: presets and command modules load on first use' },
    { field: 'skipCommitAndPush', replacement: 'return { push: false } from the workflow; mode: "shared" to try a lump' },
    { field: 'setupFn', replacement: 'run that code at the start of workflow and return what it records as variables' },
    { field: 'teardownFn', replacement: 'run it in a finally block in workflow' },
    { field: 'postSetupWorkspaceFn', replacement: 'call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree' },
    { field: 'postSetupWorkspaceCommand', replacement: 'call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree' },
    { field: 'getContextListFn', replacement: 'contexts (the same function; call files() instead of reading codeBasePaths)' },
    { field: 'contextMatchFn', replacement: 'contexts: matchFiles(...) from lumpcode' },
    { field: 'contextListJson', replacement: 'contexts: a list of contexts, fromPathTemplate(...) from lumpcode, or a function that reads the file' },
    { field: 'contextOptionsFn', replacement: 'fromPathTemplate(template, { options }) from lumpcode, or options on each context' },
];

/** One line naming every removed field found, with its replacement, and the migration link. */
export function removedFieldsMessage(found: readonly RemovedLumpField[]): string {
    const list = found.map(({ field, replacement }) => `${field} (${replacement})`).join(', ');
    return `Lump fields removed in 0.12.0: ${list}. See ${MIGRATE_0_12_DOCS_URL}`;
}

/** Fields that take a function: a string there is a 0.11 module path. */
export const MODULE_PATH_FIELDS: readonly string[] = [
    'workflow',
    'contexts',
    'disabled',
    'postTeardownWorkspaceFn',
];

/** One line naming every function field given a module path, with an import example for the first. */
export function modulePathFieldsMessage(found: readonly { field: string; value: string }[]): string {
    const list = found.map(({ field, value }) => `${field} ('${value}')`).join(', ');
    const [first] = found;
    return `Function fields take a function since 0.12.0, not a module path: ${list}. `
        + `Import the module in config.ts and pass the function, for example: import ${first.field} from '${first.value}'. `
        + `See ${MIGRATE_0_12_DOCS_URL}`;
}

/**
 * Fails, first failure wins, on removed fields, then module path strings in function fields,
 * then a missing `workflow`, then a missing `contexts`, then a `contexts` that is neither a list
 * nor a function. Unknown keys and `lumpVariables` keys are never checked.
 */
export function validateLumpJsConfigFields(input: {
    config: LumpJsConfig;
    lumpName: string;
    localConfigFolderPath: string;
}): Success<LumpJsConfig> | Failure<string> {
    const { config } = input;
    const fields = config as unknown as Record<string, unknown>;

    const removed = REMOVED_IN_0_12.filter(({ field }) => fields[field] !== undefined);
    if (removed.length > 0) return failure(removedFieldsMessage(removed));

    const modulePaths = MODULE_PATH_FIELDS.flatMap((field) => {
        const value = fields[field];
        return typeof value === 'string' ? [{ field, value }] : [];
    });
    if (modulePaths.length > 0) return failure(modulePathFieldsMessage(modulePaths));

    if (config.workflow === undefined) {
        return failure(WORKFLOW_REQUIRED);
    }

    const { contexts } = fields;
    if (contexts === undefined) return failure(CONTEXTS_REQUIRED);
    if (!Array.isArray(contexts) && typeof contexts !== 'function') {
        const kind = contexts === null ? 'null' : typeof contexts;
        return failure(`contexts must be a list of contexts or a function (got ${kind}).`);
    }
    return success(config);
}
