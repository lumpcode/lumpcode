import { beforeEach, describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import { noopLogger } from '../noopLogger';
import {
    MIGRATE_0_12_DOCS_URL,
    REMOVED_FIELD_MESSAGES,
    resetRemovedFieldWarnings,
    validateLumpJsConfigFields,
    WORKFLOW_REQUIRED,
} from './main';

const workflow = async () => ({ message: 'ok' });

function validate(config: Record<string, unknown>, warnings?: string[], lumpName = 'my-lump') {
    const logger: Logger | undefined = warnings
        ? { ...noopLogger, warn: (message) => { warnings.push(message); } }
        : undefined;
    return validateLumpJsConfigFields({
        config: config as LumpJsConfig,
        lumpName,
        localConfigFolderPath: '/tmp/project/.lumpcode',
        ...(logger ? { logger } : {}),
    });
}

describe('validateLumpJsConfigFields', () => {
    beforeEach(() => {
        resetRemovedFieldWarnings();
    });

    it('passes a workflow config through unchanged and quiet', () => {
        const warnings: string[] = [];
        const result = validate({ command: 'claude', workflow }, warnings);
        expect(result).toEqual({ success: true, data: { command: 'claude', workflow } });
        expect(warnings).toEqual([]);
    });

    it('uses the exact removal messages', () => {
        expect(REMOVED_FIELD_MESSAGES).toEqual({
            steps: `steps was removed in 0.12.0 and is ignored: write the lump's work as workflow. See ${MIGRATE_0_12_DOCS_URL}`,
            prompt: `prompt was removed in 0.12.0 and is ignored: call agent.prompt() inside workflow. See ${MIGRATE_0_12_DOCS_URL}`,
            registerCommands: 'registerCommands was removed in 0.12.0 and is ignored: presets and command modules load on first use. Delete it.',
        });
        expect(MIGRATE_0_12_DOCS_URL).toBe('https://www.lumpcode.com/docs/reference/migrate-0-12');
        expect(WORKFLOW_REQUIRED).toBe('workflow is required.');
    });

    for (const [field, value] of [
        ['steps', ['do it']],
        ['prompt', 'hello'],
        ['registerCommands', ['claude']],
    ] as const) {
        it(`warns that ${field} is ignored and strips it`, () => {
            const warnings: string[] = [];
            const result = validate({ workflow, [field]: value }, warnings);
            expect(result).toEqual({ success: true, data: { workflow } });
            expect(warnings).toEqual([REMOVED_FIELD_MESSAGES[field]]);
        });
    }

    it('stays quiet on a second load of the same lump, and warns for another lump', () => {
        const warnings: string[] = [];
        validate({ workflow, steps: ['a'] }, warnings);
        const second = validate({ workflow, steps: ['a'] }, warnings);
        expect(second).toEqual({ success: true, data: { workflow } });
        expect(warnings).toEqual([REMOVED_FIELD_MESSAGES.steps]);

        validate({ workflow, steps: ['a'] }, warnings, 'other-lump');
        expect(warnings).toEqual([REMOVED_FIELD_MESSAGES.steps, REMOVED_FIELD_MESSAGES.steps]);
    });

    it('does not count a load without a logger as warned', () => {
        validate({ workflow, prompt: 'hi' });
        const warnings: string[] = [];
        validate({ workflow, prompt: 'hi' }, warnings);
        expect(warnings).toEqual([REMOVED_FIELD_MESSAGES.prompt]);
    });

    it('fails with no workflow', () => {
        expect(validate({ command: 'claude' }, [])).toEqual({ success: false, data: WORKFLOW_REQUIRED });
    });

    it('prints the steps warning and then fails a steps lump with no workflow', () => {
        const warnings: string[] = [];
        expect(validate({ steps: ['do it'] }, warnings)).toEqual({ success: false, data: WORKFLOW_REQUIRED });
        expect(warnings).toEqual([REMOVED_FIELD_MESSAGES.steps]);
    });
});
