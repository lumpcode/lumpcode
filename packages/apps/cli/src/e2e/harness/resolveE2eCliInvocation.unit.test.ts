import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveE2eCliInvocation } from './resolveE2eCliInvocation';

describe('resolveE2eCliInvocation', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it('resolves the Node launcher by default', () => {
        delete process.env.LUMPCODE_E2E_CLI_ENTRY;
        const launcher = path.resolve(__dirname, '..', '..', '..', 'bin', 'lumpcode.js');

        expect(resolveE2eCliInvocation()).toEqual({
            executable: process.execPath,
            argsPrefix: [launcher],
        });
    });

    it('uses LUMPCODE_E2E_CLI_ENTRY when set', () => {
        const entry = path.join(os.tmpdir(), `lumpcode-e2e-launcher-${process.pid}.js`);
        fs.writeFileSync(entry, '');
        process.env.LUMPCODE_E2E_CLI_ENTRY = entry;

        try {
            expect(resolveE2eCliInvocation()).toEqual({
                executable: process.execPath,
                argsPrefix: [entry],
            });
        } finally {
            fs.unlinkSync(entry);
        }
    });
});
