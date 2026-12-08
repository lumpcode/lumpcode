import * as fs from 'node:fs';
import * as path from 'node:path';

export type E2eCliInvocation = {
    executable: string;
    argsPrefix: string[];
};

const DEFAULT_CLI_ENTRY = path.resolve(__dirname, '..', '..', '..', 'bin', 'lumpcode.js');

/** Resolves how to spawn the CLI in e2e: Node with `bin/lumpcode.js`, or `LUMPCODE_E2E_CLI_ENTRY` when set. */
export function resolveE2eCliInvocation(): E2eCliInvocation {
    const entry = process.env.LUMPCODE_E2E_CLI_ENTRY?.trim() || DEFAULT_CLI_ENTRY;
    if (!fs.existsSync(entry)) {
        throw new Error(`E2E CLI entry missing: ${entry}`);
    }
    return {
        executable: process.execPath,
        argsPrefix: [entry],
    };
}
