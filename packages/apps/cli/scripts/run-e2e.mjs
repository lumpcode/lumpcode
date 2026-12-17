#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const cliRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';
const args = process.argv.slice(2);
const forceBuild = args.includes('--ci');
const group = args.find((arg) => arg.startsWith('--group='))?.slice('--group='.length);
// Everything else goes to vitest: a file name filter (`worker-pool`) or `-t "<test name>"`.
const vitestArgs = args.filter((arg) => arg !== '--ci' && !arg.startsWith('--group='));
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

/**
 * `--group=worker`: the files that run a real worker (`startWorker` / `runWorkerUntilMarkers`),
 * most of the E2E time; `--group=fast`: every other file.
 */
function groupFiles(name) {
    if (name !== 'fast' && name !== 'worker') {
        console.error(`Unknown --group=${name} (fast or worker)`);
        process.exit(1);
    }
    const dir = path.join(cliRoot, 'src', 'e2e');
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.test.ts'));
    const runsWorker = (file) => /\b(startWorker|runWorkerUntilMarkers)\(/.test(fs.readFileSync(path.join(dir, file), 'utf8'));
    return files.filter((file) => runsWorker(file) === (name === 'worker')).map((file) => `src/e2e/${file}`);
}

const selection = group ? groupFiles(group) : [];

const vitest = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.config.e2e.ts', ...selection, ...vitestArgs], {
    cwd: cliRoot,
    stdio: 'inherit',
    shell,
    env: { ...process.env, LUMPCODE_E2E_CLI_ENTRY: launcher },
});
process.exit(vitest.status ?? 1);
