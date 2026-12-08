import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const OLD = '0.11.0';

/** Internal dependencies per package, as `^` ranges the way they are released today. */
const FIXTURE_DEPENDENCIES = {
    '@lumpcode/core': {},
    '@lumpcode/cli-types': { '@lumpcode/core': `^${OLD}` },
    '@lumpcode/cli-utils': { '@lumpcode/core': `^${OLD}`, '@lumpcode/cli-types': `^${OLD}` },
    '@lumpcode/recipes': { '@lumpcode/core': `^${OLD}`, '@lumpcode/cli-utils': `^${OLD}` },
    '@lumpcode/cli': { '@lumpcode/core': `^${OLD}`, commander: '^9.5.0' },
    lumpcode: {
        '@lumpcode/cli': `^${OLD}`,
        '@lumpcode/cli-utils': `^${OLD}`,
        '@lumpcode/recipes': `^${OLD}`,
    },
};

function createRepoCopy() {
    const root = tempRoot('lump-set-npm-versions-');
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(join(scriptsDir, 'set-npm-versions.mjs'), join(root, 'scripts', 'set-npm-versions.mjs'));
    copyFileSync(join(scriptsDir, 'npm-packages.mjs'), join(root, 'scripts', 'npm-packages.mjs'));
    for (const pkg of PUBLISHABLE_PACKAGES) {
        const filePath = join(root, pkg.packageJson);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(
            filePath,
            `${JSON.stringify({ name: pkg.workspace, version: OLD, dependencies: FIXTURE_DEPENDENCIES[pkg.workspace] }, null, 2)}\n`,
        );
    }
    return root;
}

function readDeps(root, workspace) {
    const pkg = PUBLISHABLE_PACKAGES.find((entry) => entry.workspace === workspace);
    const data = JSON.parse(readFileSync(join(root, pkg.packageJson), 'utf8'));
    return { version: data.version, dependencies: data.dependencies ?? {} };
}

describe.skip('set-npm-versions.mjs (cli-bundled-authoring-packages)', () => {
    it('writes every internal dependency as the exact release version, never ^', () => {
        const root = createRepoCopy();
        execFileSync(process.execPath, [join(root, 'scripts', 'set-npm-versions.mjs'), '0.12.0', '--no-install'], {
            cwd: root,
            encoding: 'utf8',
        });

        for (const workspace of Object.keys(FIXTURE_DEPENDENCIES)) {
            const { version, dependencies } = readDeps(root, workspace);
            expect(version).toBe('0.12.0');
            for (const [name, range] of Object.entries(dependencies)) {
                if (name in FIXTURE_DEPENDENCIES) {
                    expect(range, `${workspace} → ${name}`).toBe('0.12.0');
                }
            }
        }
    });

    it('pins lumpcode to @lumpcode/cli, cli-utils and recipes of the same release', () => {
        const root = createRepoCopy();
        execFileSync(process.execPath, [join(root, 'scripts', 'set-npm-versions.mjs'), '--minor', '--no-install'], {
            cwd: root,
            encoding: 'utf8',
        });

        expect(readDeps(root, 'lumpcode').dependencies).toEqual({
            '@lumpcode/cli': '0.12.0',
            '@lumpcode/cli-utils': '0.12.0',
            '@lumpcode/recipes': '0.12.0',
        });
    });

    it('keeps @lumpcode/cli on @lumpcode/core only and leaves external ranges alone', () => {
        const root = createRepoCopy();
        execFileSync(process.execPath, [join(root, 'scripts', 'set-npm-versions.mjs'), '0.12.0', '--no-install'], {
            cwd: root,
            encoding: 'utf8',
        });

        expect(readDeps(root, '@lumpcode/cli').dependencies).toEqual({
            '@lumpcode/core': '0.12.0',
            commander: '^9.5.0',
        });
    });
});
