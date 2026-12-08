import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Contract for backlog item `drop-sea-binaries`: Lumpcode ships through npm
 * only, with one runtime (`node dist/index.js` started by `bin/lumpcode.js`).
 * Skipped until the implementation stage lands.
 */

const cliRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.join(cliRoot, '..', '..', '..');
const thisFile = fileURLToPath(import.meta.url);

/** Built from parts so this file never matches its own scan. */
const FORBIDDEN_TOKENS = [
    ['node', ':sea'].join(''),
    ['is', 'Sea'].join(''),
    ['ESBUILD', '_BINARY_PATH'].join(''),
    ['LUMPCODE', '_SKIP_BINARY'].join(''),
];

const DELETED_SCRIPTS = [
    'scripts/native-binary.mjs',
    'scripts/native-binary.unit.test.mjs',
    'scripts/esbuild-sidecar.mjs',
    'scripts/esbuild-sidecar.unit.test.mjs',
    'scripts/build-sea.sh',
    'scripts/build-sea.ps1',
    'scripts/install.sh',
    'scripts/install-local.sh',
];

/** Git-tracked and untracked-but-not-ignored files, so stale local build outputs never count. */
function listSourceFiles(dir) {
    const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: dir,
        encoding: 'utf8',
    });
    if (result.status !== 0) {
        throw new Error(`git ls-files failed: ${result.stderr}`);
    }
    return result.stdout
        .split('\0')
        .filter(Boolean)
        .map((relativePath) => path.join(dir, relativePath))
        .filter((full) => fs.existsSync(full));
}

function readCliPackageJson() {
    return JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
}

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

describe.skip('drop-sea-binaries: no SEA code path in the CLI', () => {
    it('has no node:sea, isSea, ESBUILD_BINARY_PATH or LUMPCODE_SKIP_BINARY under packages/apps/cli', () => {
        const offenders = [];
        for (const file of listSourceFiles(cliRoot)) {
            if (file === thisFile) continue;
            const content = fs.readFileSync(file, 'utf8');
            for (const token of FORBIDDEN_TOKENS) {
                if (content.includes(token)) {
                    offenders.push(`${path.relative(cliRoot, file)}: ${token}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('deletes the SEA, native binary, esbuild sidecar and install.sh scripts', () => {
        const remaining = DELETED_SCRIPTS.filter((relativePath) =>
            fs.existsSync(path.join(cliRoot, relativePath)),
        );
        expect(remaining).toEqual([]);
    });
});

describe.skip('drop-sea-binaries: package.json builds the bundle only', () => {
    it('removes the build:sea scripts and builds with clean + build:bundle', () => {
        const { scripts } = readCliPackageJson();
        expect(scripts['build:sea']).toBeUndefined();
        expect(scripts['build:sea:windows']).toBeUndefined();
        expect(scripts.build).toBe('npm run clean && npm run build:bundle');
    });

    it('no longer cleans SEA binaries or esbuild sidecars under bin/', () => {
        const { scripts } = readCliPackageJson();
        expect(scripts.clean).not.toMatch(/lumpcode-(darwin|linux|windows)/);
        expect(scripts.clean).not.toMatch(/bin\/esbuild/);
    });

    it('drops the local install script that used install-local.sh', () => {
        const { scripts } = readCliPackageJson();
        for (const command of Object.values(scripts)) {
            expect(command).not.toMatch(/install-local\.sh|install\.sh|build-sea/);
        }
    });

    it('ships postinstall.mjs alone from scripts/', () => {
        const { files } = readCliPackageJson();
        const shippedScripts = files.filter((entry) => entry.startsWith('scripts/'));
        expect(shippedScripts).toEqual(['scripts/postinstall.mjs']);
        expect(files).toContain('bin/lumpcode.js');
    });

    it('drops postject, which only injected the SEA blob', () => {
        const pkg = readCliPackageJson();
        expect(pkg.devDependencies?.postject).toBeUndefined();
        expect(pkg.dependencies?.postject).toBeUndefined();
    });
});

describe.skip('drop-sea-binaries: launcher and postinstall in a packed layout', () => {
    /** @type {string} */
    let fakePkgRoot;

    beforeEach(() => {
        fakePkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumpcode-drop-sea-'));
        fs.mkdirSync(path.join(fakePkgRoot, 'bin'), { recursive: true });
        fs.mkdirSync(path.join(fakePkgRoot, 'dist'), { recursive: true });
        fs.mkdirSync(path.join(fakePkgRoot, 'scripts'), { recursive: true });
        fs.copyFileSync(
            path.join(cliRoot, 'bin', 'lumpcode.js'),
            path.join(fakePkgRoot, 'bin', 'lumpcode.js'),
        );
        fs.copyFileSync(
            path.join(cliRoot, 'scripts', 'postinstall.mjs'),
            path.join(fakePkgRoot, 'scripts', 'postinstall.mjs'),
        );
        fs.writeFileSync(
            path.join(fakePkgRoot, 'package.json'),
            JSON.stringify({ name: '@lumpcode/cli', version: '0.0.0-test', type: 'commonjs' }),
        );
        fs.writeFileSync(
            path.join(fakePkgRoot, 'dist', 'index.js'),
            "process.stdout.write('node-bundle:' + JSON.stringify(process.argv.slice(2)));\n",
        );
    });

    afterEach(() => {
        fs.rmSync(fakePkgRoot, { recursive: true, force: true });
    });

    it('bin/lumpcode.js runs dist/index.js with Node even when a vendor/ binary is present', () => {
        const vendorDir = path.join(fakePkgRoot, 'vendor');
        fs.mkdirSync(vendorDir);
        fs.writeFileSync(path.join(vendorDir, '.installed'), '');
        const fakeNative = path.join(
            vendorDir,
            process.platform === 'win32' ? 'lumpcode.exe' : 'lumpcode',
        );
        fs.writeFileSync(fakeNative, '#!/bin/sh\necho native-binary\n', { mode: 0o755 });

        const result = spawnSync(
            process.execPath,
            [path.join(fakePkgRoot, 'bin', 'lumpcode.js'), '--version'],
            { cwd: fakePkgRoot, encoding: 'utf8' },
        );

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe('node-bundle:["--version"]');
        expect(fs.readFileSync(path.join(cliRoot, 'bin', 'lumpcode.js'), 'utf8')).not.toMatch(/vendor/);
    });

    it('postinstall reinstalls presets and downloads no binary', () => {
        const marker = path.join(fakePkgRoot, 'presets-installed.json');
        fs.writeFileSync(
            path.join(fakePkgRoot, 'dist', 'installPresetCommands.mjs'),
            [
                "import * as fs from 'node:fs';",
                'export function resolveGlobalConfigFolderPath() { return "global-config"; }',
                'export function resolveNpmBundlePresetsDir(root) { return root + "/dist/presets"; }',
                'export async function installPresetCommands(input) {',
                `    fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify(input));`,
                '    return { installed: true, count: 1 };',
                '}',
                '',
            ].join('\n'),
        );

        const env = { ...process.env };
        delete env.CI;
        delete env.npm_config_ignore_scripts;

        const result = spawnSync(process.execPath, ['scripts/postinstall.mjs'], {
            cwd: fakePkgRoot,
            env,
            encoding: 'utf8',
        });

        expect(result.status, [result.stdout, result.stderr].join('\n')).toBe(0);
        const presetInput = JSON.parse(fs.readFileSync(marker, 'utf8'));
        expect(presetInput).toMatchObject({ overwrite: true, globalConfigFolderPath: 'global-config' });
        expect(fs.existsSync(path.join(fakePkgRoot, 'vendor'))).toBe(false);
        expect(fs.readFileSync(path.join(cliRoot, 'scripts', 'postinstall.mjs'), 'utf8')).not.toMatch(
            /native-binary|installNativeBinary/,
        );
    });
});

describe.skip('drop-sea-binaries: E2E runner is Node only', () => {
    it('run-e2e.mjs neither reads LUMPCODE_E2E_BINARY nor builds a SEA binary', () => {
        const source = fs.readFileSync(path.join(cliRoot, 'scripts', 'run-e2e.mjs'), 'utf8');
        expect(source).not.toMatch(/LUMPCODE_E2E_BINARY/);
        expect(source).not.toMatch(/build:sea|seaBinaryPath/);
        expect(source).toMatch(/LUMPCODE_E2E_CLI_ENTRY/);
        expect(source).toMatch(/build:bundle/);
    });
});

describe.skip('drop-sea-binaries: CI builds no binary and releases no asset', () => {
    const workflow = () => readRepoFile('.github/workflows/build-cli.yml');

    it('builds no SEA binary and uploads no artifact', () => {
        const yml = workflow();
        expect(yml).not.toMatch(/build-sea/);
        expect(yml).not.toMatch(/LUMPCODE_E2E_BINARY/);
        expect(yml).not.toMatch(/bin\/lumpcode-/);
        expect(yml).not.toMatch(/actions\/upload-artifact/);
        expect(yml).not.toMatch(/actions\/download-artifact/);
    });

    it('runs the CLI E2E suite with Node on Linux, macOS and Windows', () => {
        const yml = workflow();
        expect(yml).toMatch(/npm run test:e2e:ci/);
        expect(yml).toMatch(/ubuntu-/);
        expect(yml).toMatch(/macos-/);
        expect(yml).toMatch(/windows-/);
    });

    it('creates the release with generated notes and no files', () => {
        const yml = workflow();
        const releaseJob = yml.slice(yml.indexOf('\n  release:'));
        expect(releaseJob).toMatch(/softprops\/action-gh-release/);
        expect(releaseJob).toMatch(/generate_release_notes:\s*true/);
        expect(releaseJob).not.toMatch(/^\s*files:/m);
    });
});

describe.skip('drop-sea-binaries: .gitignore', () => {
    it('drops the SEA build output ignores and keeps bin/lumpcode.js tracked', () => {
        const gitignore = readRepoFile('.gitignore');
        expect(gitignore).not.toMatch(/SEA/);
        expect(gitignore).not.toMatch(/packages\/apps\/cli\/vendor\//);

        const tracked = spawnSync('git', ['ls-files', '--error-unmatch', 'packages/apps/cli/bin/lumpcode.js'], {
            cwd: repoRoot,
            encoding: 'utf8',
        });
        expect(tracked.status, tracked.stderr).toBe(0);
    });
});
