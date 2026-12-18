#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const cliPkgJson = require.resolve('@lumpcode/cli/package.json');
const cliBin = path.join(path.dirname(cliPkgJson), 'bin/lumpcode.js');
const args = process.argv.slice(2);

// The CLI serves a lump's `lumpcode` import from this folder when the project has no copy.
// An existing value is kept (tests, a dev checkout). The worker processes and every child inherit it.
const env = { ...process.env };
if (!env.LUMPCODE_LIBRARY_DIR?.trim()) {
    env.LUMPCODE_LIBRARY_DIR = packageDir;
}

const child = spawn(process.execPath, [cliBin, ...args], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env,
    windowsHide: true,
});

child.on('error', (error) => {
    console.error(error);
    process.exit(1);
});

child.on('close', (code, signal) => {
    if (signal) {
        process.kill(process.pid, signal);
        return;
    }
    process.exit(code ?? 1);
});
