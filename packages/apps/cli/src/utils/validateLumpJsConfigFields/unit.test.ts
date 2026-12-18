import { describe, expect, it } from 'vitest';

import type { LumpJsConfig } from '../../types';
import * as validateModule from './main';
import { MIGRATE_0_12_DOCS_URL, validateLumpJsConfigFields, WORKFLOW_REQUIRED } from './main';

/**
 * testImpl: REMOVED_IN_0_12, removedFieldsMessage and MODULE_PATH_FIELDS land with the impl
 * stage; read them through the namespace so this file loads before they exist.
 */
type RemovedLumpField = { field: string; replacement: string };
const {
    REMOVED_IN_0_12,
    removedFieldsMessage,
    MODULE_PATH_FIELDS,
} = validateModule as unknown as {
    REMOVED_IN_0_12: readonly RemovedLumpField[];
    removedFieldsMessage: (found: readonly RemovedLumpField[]) => string;
    MODULE_PATH_FIELDS: readonly string[];
};

const workflow = async () => ({ message: 'ok' });
/** A sourcing field, so a config is complete before and after the contexts impl. */
const contexts: unknown[] = [];

function validate(config: Record<string, unknown>) {
    return validateLumpJsConfigFields({
        config: config as LumpJsConfig,
        lumpName: 'my-lump',
        localConfigFolderPath: '/tmp/project/.lumpcode',
    });
}

function removed(...fields: string[]): RemovedLumpField[] {
    return fields.map((field) => {
        const entry = REMOVED_IN_0_12.find((candidate) => candidate.field === field);
        if (!entry) throw new Error(`${field} is not in REMOVED_IN_0_12`);
        return entry;
    });
}

describe('validateLumpJsConfigFields', () => {
    it('passes a workflow config through unchanged', () => {
        expect(validate({ command: 'claude', workflow, contexts })).toEqual({
            success: true,
            data: { command: 'claude', workflow, contexts },
        });
    });

    it('keeps the docs link and the required-workflow message', () => {
        expect(MIGRATE_0_12_DOCS_URL).toBe('https://www.lumpcode.com/docs/reference/migrate-0-12');
        expect(WORKFLOW_REQUIRED).toBe('workflow is required.');
    });

    it('fails with no workflow', () => {
        expect(validate({ command: 'claude' })).toEqual({ success: false, data: WORKFLOW_REQUIRED });
    });

    it('never checks unknown keys or lumpVariables keys', () => {
        const config = { workflow, contexts, toto: 1, lumpVariables: { model: 'x', steps: 1 } };
        expect(validate(config)).toEqual({ success: true, data: config });
    });

    it('accepts a string baseBranch, a string command and a function or boolean disabled', () => {
        for (const config of [
            { workflow, contexts, baseBranch: 'main' },
            { workflow, contexts, command: 'claude' },
            { workflow, contexts, disabled: () => true },
            { workflow, contexts, disabled: false },
        ]) {
            expect(validate(config)).toEqual({ success: true, data: config });
        }
    });

    describe('REMOVED_IN_0_12', () => {
        it('lists this ticket\'s fields in order with their replacements', () => {
            expect(REMOVED_IN_0_12.slice(0, 4)).toEqual([
                { field: 'steps', replacement: "write the lump's work as workflow" },
                { field: 'prompt', replacement: 'call agent.prompt() inside workflow' },
                { field: 'registerCommands', replacement: 'delete it: presets and command modules load on first use' },
                { field: 'skipCommitAndPush', replacement: 'return { push: false } from the workflow; mode: "shared" to try a lump' },
            ]);
            for (const { replacement } of REMOVED_IN_0_12) {
                // Lower case except field names it quotes (envFiles, refreshCommand).
                expect(replacement[0]).toBe(replacement[0]?.toLowerCase());
                expect(replacement).not.toMatch(/\.$|`|\*\*/);
            }
        });

        it('builds one line in the given order, with the migration link', () => {
            expect(removedFieldsMessage(removed('steps', 'skipCommitAndPush'))).toBe(
                'Lump fields removed in 0.12.0: steps (write the lump\'s work as workflow), skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). See https://www.lumpcode.com/docs/reference/migrate-0-12',
            );
        });

        for (const [field, value] of [
            ['steps', ['do it']],
            ['prompt', 'hello'],
            ['registerCommands', ['claude']],
            ['skipCommitAndPush', true],
        ] as const) {
            it(`fails a config with ${field}, naming it`, () => {
                expect(validate({ workflow, [field]: value })).toEqual({
                    success: false,
                    data: removedFieldsMessage(removed(field)),
                });
            });
        }

        it('names every removed field found in list order, whatever the key order', () => {
            const result = validate({ skipCommitAndPush: false, workflow, steps: [] });
            expect(result).toEqual({
                success: false,
                data: 'Lump fields removed in 0.12.0: steps (write the lump\'s work as workflow), skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). See https://www.lumpcode.com/docs/reference/migrate-0-12',
            });
            if (result.success) throw new Error('unreachable');
            expect(result.data).not.toContain('\n');
        });

        describe('setupFn and teardownFn', () => {
            const setupFnText = 'setupFn (run that code at the start of workflow and return what it records as variables)';
            const teardownFnText = 'teardownFn (run it in a finally block in workflow)';

            for (const [field, text] of [['setupFn', setupFnText], ['teardownFn', teardownFnText]] as const) {
                it(`fails a config with ${field}, a function or a module path, naming its replacement`, () => {
                    for (const value of [() => undefined, `./${field}.ts`]) {
                        expect(validate({ workflow, [field]: value })).toEqual({
                            success: false,
                            data: `Lump fields removed in 0.12.0: ${text}. See ${MIGRATE_0_12_DOCS_URL}`,
                        });
                    }
                });
            }

            it('names both with another removed field in one line, in list order', () => {
                expect(validate({ teardownFn: () => undefined, workflow, setupFn: () => ({}), steps: [] })).toEqual({
                    success: false,
                    data: `Lump fields removed in 0.12.0: steps (write the lump's work as workflow), ${setupFnText}, ${teardownFnText}. See ${MIGRATE_0_12_DOCS_URL}`,
                });
            });
        });

        describe('postSetupWorkspaceFn and postSetupWorkspaceCommand', () => {
            const replacement = 'call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree';

            for (const [field, value] of [
                ['postSetupWorkspaceFn', () => undefined],
                ['postSetupWorkspaceFn', './hooks/postSetupWorkspace.ts'],
                ['postSetupWorkspaceCommand', 'npm ci'],
            ] as const) {
                it(`fails a config with ${field} (${typeof value}), naming it and once`, () => {
                    expect(validate({ workflow, [field]: value })).toEqual({
                        success: false,
                        data: `Lump fields removed in 0.12.0: ${field} (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
                    });
                });
            }

            it('names both in one line, in list order', () => {
                expect(validate({ postSetupWorkspaceCommand: 'npm ci', workflow, postSetupWorkspaceFn: () => undefined })).toEqual({
                    success: false,
                    data: `Lump fields removed in 0.12.0: postSetupWorkspaceFn (${replacement}), postSetupWorkspaceCommand (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
                });
            });

            it('leaves postSetupWorkspaceFn out of the module path fields', () => {
                expect(MODULE_PATH_FIELDS).not.toContain('postSetupWorkspaceFn');
                expect(MODULE_PATH_FIELDS).toContain('postTeardownWorkspaceFn');
            });
        });

        it('does not count a key set to undefined', () => {
            expect(validate({ workflow, contexts, steps: undefined, skipCommitAndPush: undefined }).success).toBe(true);
        });
    });

    describe('module paths', () => {
        it('lists the function fields', () => {
            expect(MODULE_PATH_FIELDS).toEqual(expect.arrayContaining([
                'workflow',
                'disabled',
                'postTeardownWorkspaceFn',
            ]));
            expect(MODULE_PATH_FIELDS).not.toContain('baseBranch');
            expect(MODULE_PATH_FIELDS).not.toContain('command');
        });

        it('fails a string workflow with the import hint', () => {
            const expected = 'Function fields take a function since 0.12.0, not a module path: workflow (\'./workflow.ts\'). Import the module in config.ts and pass the function, for example: import workflow from \'./workflow.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12';
            expect(validate({ workflow: './workflow.ts' })).toEqual({ success: false, data: expected });
        });

        it('names two string fields in one line, the first in the import example', () => {
            const result = validate({ workflow: './workflow.ts', disabled: './off.ts' });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toBe(
                'Function fields take a function since 0.12.0, not a module path: workflow (\'./workflow.ts\'), disabled (\'./off.ts\'). Import the module in config.ts and pass the function, for example: import workflow from \'./workflow.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12',
            );
        });

        it('fails a string disabled with no workflow at the module-path check', () => {
            const result = validate({ disabled: './off.ts' });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data).toMatch(/^Function fields take a function since 0\.12\.0, not a module path: disabled \('\.\/off\.ts'\)\./);
        });
    });

    describe('check order', () => {
        it('a removed field wins over a module path', () => {
            expect(validate({ workflow: './workflow.ts', steps: ['a'] })).toEqual({
                success: false,
                data: removedFieldsMessage(removed('steps')),
            });
        });

        it('a removed field wins over a missing workflow', () => {
            expect(validate({ steps: ['do it'] })).toEqual({
                success: false,
                data: removedFieldsMessage(removed('steps')),
            });
        });
    });

    // contexts: unskip in the impl stage.
    describe('contexts and the old sourcing fields', () => {
        const SOURCING_REQUIRED = 'Either contexts, getContextListFn, contextMatchFn or contextListJson must be provided.';
        const list = [{ name: 'a', variables: {} }];

        it('fails with no sourcing field at all', () => {
            expect(validate({ workflow })).toEqual({ success: false, data: SOURCING_REQUIRED });
        });

        it('reports a missing workflow first', () => {
            expect(validate({})).toEqual({ success: false, data: WORKFLOW_REQUIRED });
        });

        it('passes contexts as a list or a function, and each old field alone', () => {
            for (const config of [
                { workflow, contexts: list },
                { workflow, contexts: async () => list },
                { workflow, getContextListFn: () => list },
                { workflow, contextMatchFn: () => null },
                { workflow, contextListJson: { FILE: 'src/{NAME}.ts' } },
                { workflow, contextListJson: './contexts.json' },
            ]) {
                expect(validate(config)).toEqual({ success: true, data: config });
            }
        });

        it('fails contexts with an old sourcing field, naming the first one found', () => {
            expect(validate({ workflow, contexts: list, contextMatchFn: () => null })).toEqual({
                success: false,
                data: 'Set contexts or contextMatchFn, not both.',
            });
            expect(validate({ workflow, contexts: list, contextListJson: [], getContextListFn: () => list })).toEqual({
                success: false,
                data: 'Set contexts or getContextListFn, not both.',
            });
        });

        it('fails contexts with contextOptionsFn, which contexts would silently ignore', () => {
            expect(validate({ workflow, contexts: list, contextOptionsFn: () => ({ priority: 1 }) })).toEqual({
                success: false,
                data: 'Set contexts or contextOptionsFn, not both.',
            });
        });

        it('lists contexts with the function fields: a string is a module path', () => {
            expect(MODULE_PATH_FIELDS).toContain('contexts');
            expect(validate({ workflow, contexts: './list.ts' })).toEqual({
                success: false,
                data: 'Function fields take a function since 0.12.0, not a module path: contexts (\'./list.ts\'). Import the module in config.ts and pass the function, for example: import contexts from \'./list.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12',
            });
        });

        it('fails contexts that is neither a list nor a function', () => {
            for (const [value, kind] of [[{}, 'object'], [1, 'number'], [true, 'boolean']] as const) {
                expect(validate({ workflow, contexts: value })).toEqual({
                    success: false,
                    data: `contexts must be a list of contexts or a function (got ${kind}).`,
                });
            }
        });
    });
});
