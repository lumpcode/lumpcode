import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const metaDir = __dirname;
const metaBinPath = path.join(metaDir, 'bin', 'lumpcode.js');

type PackageJson = {
    name: string;
    version: string;
    main?: string;
    types?: string;
    exports?: Record<string, unknown>;
    files?: string[];
    bin?: Record<string, string>;
    dependencies?: Record<string, string>;
};

async function readMetaPackageJson(): Promise<PackageJson> {
    return JSON.parse(await fs.readFile(path.join(metaDir, 'package.json'), 'utf-8')) as PackageJson;
}

function exportNames(mod: Record<string, unknown>): string[] {
    return Object.keys(mod).filter((name) => name !== 'default' && name !== '__esModule');
}

describe.skip('lumpcode package: library entry', () => {
    it('M1 @lumpcode/cli-utils and @lumpcode/recipes share no export name', async () => {
        const cliUtils = (await import('@lumpcode/cli-utils')) as Record<string, unknown>;
        const recipes = (await import('@lumpcode/recipes')) as Record<string, unknown>;
        const recipeNames = new Set(exportNames(recipes));

        const shared = exportNames(cliUtils).filter((name) => recipeNames.has(name));
        expect(shared).toEqual([]);
    });

    it('M2 the root entry exposes defineConfig, retryUntilGreen and every export of both packages', async () => {
        const lumpcode = (await import('lumpcode')) as Record<string, unknown>;
        const cliUtils = (await import('@lumpcode/cli-utils')) as Record<string, unknown>;
        const recipes = (await import('@lumpcode/recipes')) as Record<string, unknown>;

        expect(typeof lumpcode.defineConfig).toBe('function');
        expect(typeof lumpcode.retryUntilGreen).toBe('function');
        expect(lumpcode.defineConfig).toBe(cliUtils.defineConfig);
        expect(lumpcode.retryUntilGreen).toBe(recipes.retryUntilGreen);
        expect(exportNames(lumpcode).sort()).toEqual([...exportNames(cliUtils), ...exportNames(recipes)].sort());
    });

    it('M3 package.json publishes one typed root entry next to the bin', async () => {
        const pkg = await readMetaPackageJson();
        expect(pkg.bin).toEqual({ lumpcode: './bin/lumpcode.js' });
        expect(pkg.main).toBeTruthy();
        expect(pkg.types).toBeTruthy();
        expect(Object.keys(pkg.exports ?? {}).filter((key) => key !== './package.json')).toEqual(['.']);
        const root = pkg.exports?.['.'] as Record<string, unknown> | undefined;
        expect(root).toBeTypeOf('object');
        expect(root?.types).toBeTruthy();
        // `files` ships the bin and the built entry.
        const shipped = (file: string) => {
            const normalized = file.replace(/^\.\//, '');
            return (pkg.files ?? []).some((entry) => {
                const prefix = entry.replace(/^\.\//, '').replace(/\/$/, '');
                return normalized === prefix || normalized.startsWith(`${prefix}/`);
            });
        };
        expect(shipped('bin/lumpcode.js')).toBe(true);
        expect(shipped(String(pkg.main))).toBe(true);
        expect(shipped(String(pkg.types))).toBe(true);

        // The built declaration re-exports both packages.
        const dts = await fs.readFile(path.join(metaDir, String(pkg.types)), 'utf-8');
        expect(dts).toMatch(/export \* from ['"]@lumpcode\/cli-utils['"]/);
        expect(dts).toMatch(/export \* from ['"]@lumpcode\/recipes['"]/);
    });

    it('M4 depends on @lumpcode/cli, cli-utils and recipes at its own exact version', async () => {
        const pkg = await readMetaPackageJson();
        expect(pkg.dependencies).toEqual({
            '@lumpcode/cli': pkg.version,
            '@lumpcode/cli-utils': pkg.version,
            '@lumpcode/recipes': pkg.version,
        });
    });
});

describe.skip('lumpcode package: bin passes LUMPCODE_LIBRARY_DIR', () => {
    let root: string;
    let installedMetaDir: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'lumpcode-meta-bin-'));
        // Layout of a global install: <prefix>/lib/node_modules/lumpcode with @lumpcode/cli nested below it.
        installedMetaDir = path.join(root, 'lib', 'node_modules', 'lumpcode');
        await fs.mkdir(path.join(installedMetaDir, 'bin'), { recursive: true });
        await fs.copyFile(metaBinPath, path.join(installedMetaDir, 'bin', 'lumpcode.js'));
        await fs.copyFile(path.join(metaDir, 'package.json'), path.join(installedMetaDir, 'package.json'));

        const fakeCliDir = path.join(installedMetaDir, 'node_modules', '@lumpcode', 'cli');
        await fs.mkdir(path.join(fakeCliDir, 'bin'), { recursive: true });
        await fs.writeFile(
            path.join(fakeCliDir, 'package.json'),
            `${JSON.stringify({ name: '@lumpcode/cli', version: '0.0.0-fake', type: 'commonjs' })}\n`,
        );
        await fs.writeFile(
            path.join(fakeCliDir, 'bin', 'lumpcode.js'),
            'process.stdout.write(JSON.stringify({ libraryDir: process.env.LUMPCODE_LIBRARY_DIR ?? null, argv: process.argv.slice(2) }));\n',
        );
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    function runInstalledBin(env: NodeJS.ProcessEnv): { libraryDir: string | null; argv: string[] } {
        const result = spawnSync(process.execPath, [path.join(installedMetaDir, 'bin', 'lumpcode.js'), 'lump-plan', 'x'], {
            cwd: root,
            env,
            encoding: 'utf-8',
        });
        expect(result.status, result.stderr).toBe(0);
        return JSON.parse(result.stdout) as { libraryDir: string | null; argv: string[] };
    }

    it('M5 sets LUMPCODE_LIBRARY_DIR to its own package folder for the @lumpcode/cli process', async () => {
        const env = { ...process.env };
        delete env.LUMPCODE_LIBRARY_DIR;

        const out = runInstalledBin(env);
        expect(out.argv).toEqual(['lump-plan', 'x']);
        expect(out.libraryDir).not.toBeNull();
        expect(await fs.realpath(out.libraryDir!)).toBe(await fs.realpath(installedMetaDir));
    });

    it('M6 keeps an existing LUMPCODE_LIBRARY_DIR', async () => {
        const custom = path.join(root, 'dev-checkout');
        const out = runInstalledBin({ ...process.env, LUMPCODE_LIBRARY_DIR: custom });
        expect(out.libraryDir).toBe(custom);
    });
});
