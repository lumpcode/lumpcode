import { describe, expect, it } from 'vitest';

import { MIGRATE_0_12_DOCS_URL } from '../validateLumpJsConfigFields';
import { rejectCommandLifecycleExports } from './main';

const command = () => ({ executable: 'echo', args: ['ok'] });

function message(exports: string): string {
    return `Command module 'old' exports ${exports}, removed in 0.12.0: `
        + `createSession alone creates sessions. Delete them. See ${MIGRATE_0_12_DOCS_URL}`;
}

// remove-lifecycle-hooks: unskip in the impl stage.
describe.skip('rejectCommandLifecycleExports', () => {
    it('accepts a module with command only', () => {
        expect(rejectCommandLifecycleExports({ module: { command }, name: 'old' })).toEqual({
            success: true,
            data: undefined,
        });
    });

    it('accepts a module with command, createSession and presentOutput', () => {
        const module = {
            command,
            createSession: async () => 'chat-1',
            presentOutput: () => () => undefined,
        };

        expect(rejectCommandLifecycleExports({ module, name: 'old' }).success).toBe(true);
    });

    it('fails on a setup export, naming setup only', () => {
        const module = { command, setup: () => ({ sessionId: 'chat-1' }) };

        expect(rejectCommandLifecycleExports({ module, name: 'old' })).toEqual({
            success: false,
            data: message('setup'),
        });
    });

    it('fails on a teardown export, naming teardown only', () => {
        const module = { command, teardown: () => undefined };

        expect(rejectCommandLifecycleExports({ module, name: 'old' })).toEqual({
            success: false,
            data: message('teardown'),
        });
    });

    it('fails on both exports, naming setup and teardown', () => {
        const module = { command, setup: () => undefined, teardown: () => undefined };

        expect(rejectCommandLifecycleExports({ module, name: 'old' })).toEqual({
            success: false,
            data: message('setup and teardown'),
        });
    });

    it('names the module it was given', () => {
        const result = rejectCommandLifecycleExports({ module: { command, setup: () => undefined }, name: 'codex' });

        expect(result.success).toBe(false);
        expect(result.data).toMatch(/^Command module 'codex' exports setup, removed in 0\.12\.0:/);
    });

    it('lets an export set to undefined pass', () => {
        const module = { command, setup: undefined, teardown: undefined };

        expect(rejectCommandLifecycleExports({ module, name: 'old' }).success).toBe(true);
    });

    it('fails on any other value, functions or not', () => {
        for (const value of [null, false, 0, '', 'setup.ts', {}]) {
            expect(rejectCommandLifecycleExports({ module: { command, setup: value }, name: 'old' })).toEqual({
                success: false,
                data: message('setup'),
            });
        }
    });
});
