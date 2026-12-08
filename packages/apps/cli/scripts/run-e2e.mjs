#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const cliRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';
const forceBuild = process.argv.includes('--ci');
const launcher = path.join(cliRoot, 'bin', 'lumpcode.js');
const bundle = path.join(cliRoot, 'dist', 'index.js');

function runNpmScript(scriptName) {
    const result = spawnSync('npm', ['run', scriptName], { cwd: cliRoot, stdio: 'inherit', shell });
    if (result.status !== 0) process.exit(result.status ?? 1);
}

function prepareBundle() {
    if (forceBuild) {
        runNpmScript('build:bundle');
    } else if (!fs.existsSync(bundle)) {
        console.error('E2E bundle missing; running build:bundle…');
        runNpmScript('build:bundle');
    }
    if (!fs.existsSync(launcher) || !fs.existsSync(bundle)) {
        console.error(`Expected ${launcher} and ${bundle} after build:bundle`);
        process.exit(1);
    }
}

prepareBundle();

const vitest = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.config.e2e.ts'], {
    cwd: cliRoot,
    stdio: 'inherit',
    shell,
    env: { ...process.env, LUMPCODE_E2E_CLI_ENTRY: launcher },
});
process.exit(vitest.status ?? 1);
