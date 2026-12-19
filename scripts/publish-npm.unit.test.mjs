import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { PUBLISHABLE_PACKAGES } from './npm-packages.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const roots = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

function tempRoot(prefix) {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (rel.startsWith('..') || rel === '') {
        throw new Error(`refusing to use a path outside os.tmpdir(): ${root}`);
    }
    roots.push(root);
    return root;
}

const STABLE = '0.11.0';
const NIGHTLY = '0.0.0-nightly.20261219-143205.sha-abc1234';

const FIXTURE_DEPENDENCIES = {
    '@lumpcode/core': {},
    '@lumpcode/cli-types': { '@lumpcode/core': STABLE },
    '@lumpcode/cli-utils': { '@lumpcode/core': STABLE, '@lumpcode/cli-types': STABLE },
    '@lumpcode/recipes': { '@lumpcode/core': STABLE, '@lumpcode/cli-utils': STABLE },
    '@lumpcode/cli': { '@lumpcode/core': STABLE, commander: '^9.5.0' },
    lumpcode: { '@lumpcode/cli': STABLE, '@lumpcode/cli-utils': STABLE, '@lumpcode/recipes': STABLE },
};

/**
 * Stand-in for the npm CLI: logs each call with the package.json the `-w` workspace has at
 * that moment, answers `whoami` and `view` (versions listed in FAKE_NPM_PUBLISHED exist).
 */
const FAKE_NPM = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
const packages = JSON.parse(process.env.FAKE_NPM_PACKAGES);
const ws = args.find((arg) => arg.startsWith('-w='));
let manifest = null;
if (ws) {
  const pkg = packages.find((entry) => entry.workspace === ws.slice(3));
  manifest = JSON.parse(readFileSync(join(process.cwd(), pkg.packageJson), 'utf8'));
}
appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ args, manifest }) + '\\n');
if (process.env.FAKE_NPM_INTERRUPT === args[0]) {
  // Ctrl-C: SIGINT to the whole process group (publish-npm.mjs and this child).
  process.kill(0, 'SIGINT');
  setTimeout(() => process.exit(0), 10000);
} else answer();
function answer() {
if (args[0] === 'whoami') { console.log('tester'); process.exit(0); }
if (args[0] === 'view') {
  const spec = args[1];
  const at = spec.lastIndexOf('@');
  const published = (process.env.FAKE_NPM_PUBLISHED || '').split(',').filter(Boolean);
  if (published.includes(spec)) { console.log(JSON.stringify(spec.slice(at + 1))); process.exit(0); }
  console.error('E404'); process.exit(1);
}
process.exit(0);
}
`;

function createRepoCopy() {
    const root = tempRoot('lump-publish-npm-');
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(join(scriptsDir, 'publish-npm.mjs'), join(root, 'scripts', 'publish-npm.mjs'));
    copyFileSync(join(scriptsDir, 'npm-packages.mjs'), join(root, 'scripts', 'npm-packages.mjs'));
    for (const pkg of PUBLISHABLE_PACKAGES) {
        const filePath = join(root, pkg.packageJson);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(
            filePath,
            `${JSON.stringify({ name: pkg.workspace, version: STABLE, dependencies: FIXTURE_DEPENDENCIES[pkg.workspace] }, null, 2)}\n`,
        );
    }
    const binDir = join(root, 'fake-bin');
    mkdirSync(binDir);
    writeFileSync(join(binDir, 'npm'), FAKE_NPM);
    chmodSync(join(binDir, 'npm'), 0o755);
    return root;
}

function snapshotPackageJsons(root) {
    return Object.fromEntries(
        PUBLISHABLE_PACKAGES.map((pkg) => [pkg.workspace, readFileSync(join(root, pkg.packageJson), 'utf8')]),
    );
}

function runPublish(root, args, { published = [] } = {}) {
    const log = join(root, 'npm-calls.jsonl');
    const env = {
        ...process.env,
        PATH: `${join(root, 'fake-bin')}:${process.env.PATH}`,
        FAKE_NPM_LOG: log,
        FAKE_NPM_PACKAGES: JSON.stringify(PUBLISHABLE_PACKAGES),
        FAKE_NPM_PUBLISHED: published.join(','),
    };
    delete env.GITHUB_ACTIONS;
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
    delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'publish-npm.mjs'), ...args], {
        cwd: root,
        encoding: 'utf8',
        env,
    });
    const calls = existsSync(log)
        ? readFileSync(log, 'utf8')
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
        : [];
    return { ...result, calls };
}

/** Runs the script as its own process group, so a group-wide SIGINT stays inside it. */
function runPublishInterrupted(root, args, interruptAt) {
    const log = join(root, 'npm-calls.jsonl');
    const env = {
        ...process.env,
        PATH: `${join(root, 'fake-bin')}:${process.env.PATH}`,
        FAKE_NPM_LOG: log,
        FAKE_NPM_PACKAGES: JSON.stringify(PUBLISHABLE_PACKAGES),
        FAKE_NPM_INTERRUPT: interruptAt,
    };
    delete env.GITHUB_ACTIONS;
    const child = spawn(process.execPath, [join(root, 'scripts', 'publish-npm.mjs'), ...args], {
        cwd: root,
        env,
        detached: true,
        stdio: 'ignore',
    });
    return new Promise((resolvePromise) => {
        child.on('close', (status, signal) => {
            const calls = existsSync(log)
                ? readFileSync(log, 'utf8')
                      .trim()
                      .split('\n')
                      .filter(Boolean)
                      .map((line) => JSON.parse(line))
                : [];
            resolvePromise({ status, signal, calls });
        });
    });
}

const ALL_WORKSPACES = PUBLISHABLE_PACKAGES.map((pkg) => pkg.workspace);

function callsOf(calls, command) {
    return calls.filter((call) => call.args[0] === command);
}

describe('publish-npm.mjs (nightly-builds)', () => {
    it('without new flags publishes every package at its committed version on latest, in order', () => {
        const root = createRepoCopy();
        const { status, calls } = runPublish(root, []);

        expect(status).toBe(0);
        const publishes = callsOf(calls, 'publish');
        expect(publishes.map((call) => call.manifest.name)).toEqual(ALL_WORKSPACES);
        for (const call of publishes) {
            expect(call.args).toEqual(['publish', `-w=${call.manifest.name}`, '--tag', 'latest', '--access', 'public']);
            expect(call.manifest.version).toBe(STABLE);
        }
    });

    it('--version stamps all six packages and exact internal deps before building, and forwards --tag', () => {
        const root = createRepoCopy();
        const before = snapshotPackageJsons(root);
        const { status, calls, stdout } = runPublish(root, ['--tag', 'nightly', '--version', NIGHTLY]);

        expect(status).toBe(0);
        const builds = callsOf(calls, 'run');
        expect(builds.map((call) => call.manifest.name)).toEqual(ALL_WORKSPACES);
        for (const call of [...builds, ...callsOf(calls, 'publish')]) {
            expect(call.manifest.version, call.manifest.name).toBe(NIGHTLY);
            for (const [dep, range] of Object.entries(call.manifest.dependencies)) {
                expect(range, `${call.manifest.name} → ${dep}`).toBe(dep in FIXTURE_DEPENDENCIES ? NIGHTLY : '^9.5.0');
            }
        }
        const publishes = callsOf(calls, 'publish');
        expect(publishes).toHaveLength(6);
        for (const call of publishes) {
            expect(call.args).toEqual(['publish', `-w=${call.manifest.name}`, '--tag', 'nightly', '--access', 'public']);
        }
        expect(stdout).toContain('npm i -g lumpcode@nightly');
        // Working-tree stamp only: every package.json is restored.
        expect(snapshotPackageJsons(root)).toEqual(before);
    });

    it('--dry-run with --version packs the stamped version, publishes nothing, and restores package.json', () => {
        const root = createRepoCopy();
        const before = snapshotPackageJsons(root);
        const { status, calls, stdout } = runPublish(root, ['--dry-run', '--tag=nightly', `--version=${NIGHTLY}`]);

        expect(status).toBe(0);
        expect(callsOf(calls, 'publish')).toEqual([]);
        expect(callsOf(calls, 'whoami')).toEqual([]);
        const packs = callsOf(calls, 'pack');
        expect(packs.map((call) => call.manifest.version)).toEqual(Array(6).fill(NIGHTLY));
        expect(stdout).toContain(`lumpcode@${NIGHTLY}`);
        expect(snapshotPackageJsons(root)).toEqual(before);
    });

    it.each([
        ['default tag', ['--version', NIGHTLY]],
        ['explicit latest', ['--version', NIGHTLY, '--tag', 'latest']],
    ])('refuses a prerelease version on latest before building (%s)', (_label, args) => {
        const root = createRepoCopy();
        const { status, calls, stderr } = runPublish(root, args);

        expect(status).not.toBe(0);
        expect(stderr).toMatch(/Pass an explicit non-latest --tag/);
        expect(calls).toEqual([]);
    });

    it('refuses a committed prerelease version on latest too', () => {
        const root = createRepoCopy();
        const corePath = join(root, PUBLISHABLE_PACKAGES[0].packageJson);
        writeFileSync(corePath, JSON.stringify({ name: '@lumpcode/core', version: '0.12.0-rc.1' }));
        const { status, calls } = runPublish(root, ['--packages', 'core']);

        expect(status).not.toBe(0);
        expect(calls).toEqual([]);
    });

    it('rejects an invalid --version and a version used as --tag', () => {
        const root = createRepoCopy();
        expect(runPublish(root, ['--version', 'banana', '--tag', 'nightly']).status).not.toBe(0);
        expect(runPublish(root, ['--tag', '1.2.3']).status).not.toBe(0);
        expect(runPublish(root, ['--tag']).status).not.toBe(0);
    });

    it('skips every package when the stamped version is already on npm (rerun of a nightly tag)', () => {
        const root = createRepoCopy();
        const { status, calls, stdout } = runPublish(root, ['--tag', 'nightly', '--version', NIGHTLY], {
            published: ALL_WORKSPACES.map((name) => `${name}@${NIGHTLY}`),
        });

        expect(status).toBe(0);
        expect(callsOf(calls, 'publish')).toEqual([]);
        expect(stdout).toContain('Nothing published');
    });

    it('resumes a partial nightly publish with only the missing packages', () => {
        const root = createRepoCopy();
        const { status, calls } = runPublish(root, ['--tag', 'nightly', '--version', NIGHTLY], {
            published: ['@lumpcode/core', '@lumpcode/cli-types', '@lumpcode/cli-utils'].map((name) => `${name}@${NIGHTLY}`),
        });

        expect(status).toBe(0);
        expect(callsOf(calls, 'publish').map((call) => call.manifest.name)).toEqual([
            '@lumpcode/recipes',
            '@lumpcode/cli',
            'lumpcode',
        ]);
    });

    it('with --packages stamps only internal deps between selected packages', () => {
        const root = createRepoCopy();
        const { status, calls } = runPublish(root, ['--dry-run', '--tag', 'nightly', '--version', NIGHTLY, '--packages', 'core,cli']);

        expect(status).toBe(0);
        const packs = callsOf(calls, 'pack');
        expect(packs.map((call) => [call.manifest.name, call.manifest.version, call.manifest.dependencies])).toEqual([
            ['@lumpcode/core', NIGHTLY, {}],
            ['@lumpcode/cli', NIGHTLY, { '@lumpcode/core': NIGHTLY, commander: '^9.5.0' }],
        ]);
    });

    it.runIf(process.platform !== 'win32').each(['run', 'view'])(
        'Ctrl-C during npm %s restores every stamped package.json and publishes nothing',
        async (interruptAt) => {
            const root = createRepoCopy();
            const before = snapshotPackageJsons(root);
            const { status, calls } = await runPublishInterrupted(
                root,
                ['--tag', 'nightly', '--version', NIGHTLY],
                interruptAt,
            );

            expect(status).not.toBe(0);
            expect(callsOf(calls, interruptAt).length).toBe(1);
            expect(callsOf(calls, 'publish')).toEqual([]);
            expect(snapshotPackageJsons(root)).toEqual(before);
        },
    );

    it('documents --tag and --version in --help', () => {
        const root = createRepoCopy();
        const { status, stdout } = runPublish(root, ['--help']);
        expect(status).toBe(0);
        expect(stdout).toContain('--tag <dist-tag>');
        expect(stdout).toContain('--version <semver>');
    });
});
