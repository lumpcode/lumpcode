import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    CLI_VERSION,
    createFakeLumpcodeLibrary,
    SCOPED_AUTHORING_PACKAGES,
    withLumpcodeLibraryDir,
    writeProjectAuthoringPackage,
} from '../../testing/authoringLibraryFixtures';
import { ensureLumpcodeTsconfig, writeAuthoringTypes } from './main';


/** Scoped packages' types sit under `lumpcode/node_modules/`, so only `lumpcode`'s re-exports reach them. */
function scopedTypesDir(typesDir: string, name: string): string {
    return path.join(typesDir, 'lumpcode', 'node_modules', ...name.split('/'));
}

async function exists(filePath: string): Promise<boolean> {
    return fs.access(filePath).then(
        () => true,
        () => false,
    );
}

async function listFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    async function walk(current: string) {
        for (const entry of await fs.readdir(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) await walk(full);
            else out.push(path.relative(dir, full));
        }
    }
    await walk(dir);
    return out.sort();
}

function expectOk(result: { success: boolean; data?: unknown }) {
    expect(result.success, String(result.data)).toBe(true);
}

describe.skip('writeAuthoringTypes', () => {
    let root: string;
    let projectRoot: string;
    let typesDir: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-authoring-types-'));
        projectRoot = path.join(root, 'project');
        typesDir = path.join(projectRoot, '.lumpcode', '.types');
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    it('WT1 copies lumpcode and, nested under its node_modules, the four scoped packages (package.json and .d.ts only)', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });

        for (const name of SCOPED_AUTHORING_PACKAGES) {
            const pkgDir = scopedTypesDir(typesDir, name);
            const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf-8')) as { name: string };
            expect(pkg.name).toBe(name);
            expect(await exists(path.join(pkgDir, 'index.d.ts'))).toBe(true);
        }

        // lumpcode's own re-export entry. No scoped package at the top level, where a lump would resolve it.
        expect(await exists(path.join(typesDir, '@lumpcode'))).toBe(false);
        const lumpcodeDir = path.join(typesDir, 'lumpcode');
        expect(JSON.parse(await fs.readFile(path.join(lumpcodeDir, 'package.json'), 'utf-8'))).toMatchObject({
            name: 'lumpcode',
        });
        expect(await fs.readFile(path.join(lumpcodeDir, 'dist', 'index.d.ts'), 'utf-8')).toContain(
            "export * from '@lumpcode/recipes';",
        );

        const files = await listFiles(typesDir);
        expect(files.filter((file) => /\.(c|m)?js$/.test(file))).toEqual([]);
        expect(files.every((file) => file === '.version' || file.endsWith('package.json') || file.endsWith('.d.ts'))).toBe(
            true,
        );
    });

    it('WT2 records the CLI version in .lumpcode/.types/.version', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });

        expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
    });

    it('WT3 leaves the folder untouched when .version matches the running CLI', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
            const sentinel = path.join(scopedTypesDir(typesDir, '@lumpcode/recipes'), 'sentinel.d.ts');
            await fs.writeFile(sentinel, 'export {};\n', 'utf-8');
            const recipesDts = path.join(scopedTypesDir(typesDir, '@lumpcode/recipes'), 'index.d.ts');
            const before = await fs.stat(recipesDts);

            expectOk(await writeAuthoringTypes({ projectRoot }));

            expect(await exists(sentinel)).toBe(true);
            expect((await fs.stat(recipesDts)).mtimeMs).toBe(before.mtimeMs);
        });
    });

    it('WT4 rewrites the whole folder when .version differs from the running CLI', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });
        const stale = path.join(scopedTypesDir(typesDir, '@lumpcode/recipes'), 'stale.d.ts');
        await fs.mkdir(path.dirname(stale), { recursive: true });
        await fs.writeFile(stale, 'export {};\n', 'utf-8');
        await fs.writeFile(path.join(typesDir, '.version'), '0.0.0-older-cli\n', 'utf-8');

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });

        expect(await exists(stale)).toBe(false);
        expect(await exists(path.join(scopedTypesDir(typesDir, '@lumpcode/recipes'), 'index.d.ts'))).toBe(true);
        expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
    });

    it('WT5 writes nothing when LUMPCODE_LIBRARY_DIR is unset', async () => {
        await withLumpcodeLibraryDir(undefined, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });
        expect(await exists(typesDir)).toBe(false);
    });

    it('WT6 adds .lumpcode/.types/ to the root .gitignore once, keeping existing lines', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });
        await fs.writeFile(path.join(projectRoot, '.gitignore'), 'dist/\n', 'utf-8');

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });

        const lines = (await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8')).split(/\r?\n/);
        expect(lines).toContain('dist/');
        expect(lines.filter((line) => line.trim() === '.lumpcode/.types/')).toHaveLength(1);
    });

    it('WT7 writes the folder even when the project installs lumpcode (one rule, whatever the project has)', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: path.join(root, 'global'), version: '0.0.9' });
        await writeProjectAuthoringPackage({ root: projectRoot, name: 'lumpcode', version: '0.0.5' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expectOk(await writeAuthoringTypes({ projectRoot }));
        });

        expect(JSON.parse(await fs.readFile(path.join(typesDir, 'lumpcode', 'package.json'), 'utf-8'))).toMatchObject({
            name: 'lumpcode',
            version: '0.0.9',
        });
    });
});

type LumpcodeTsconfig = {
    compilerOptions: {
        noEmit?: boolean;
        strict?: boolean;
        moduleResolution?: string;
        types?: string[];
        paths?: Record<string, string[]>;
    };
    include?: string[];
};

describe.skip('ensureLumpcodeTsconfig', () => {
    let root: string;
    let projectRoot: string;
    let tsconfigPath: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-authoring-tsconfig-'));
        projectRoot = path.join(root, 'project');
        tsconfigPath = path.join(projectRoot, '.lumpcode', 'tsconfig.json');
        await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    async function readTsconfig(): Promise<LumpcodeTsconfig> {
        return JSON.parse(await fs.readFile(tsconfigPath, 'utf-8')) as LumpcodeTsconfig;
    }

    it('TC1 writes .lumpcode/tsconfig.json when missing', async () => {
        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));

        const tsconfig = await readTsconfig();
        expect(tsconfig.compilerOptions).toMatchObject({ noEmit: true, strict: true });
        expect(tsconfig.compilerOptions.moduleResolution?.toLowerCase()).toBe('bundler');
        expect(tsconfig.include).toEqual(['**/*.ts']);
    });

    it('TC2 maps only lumpcode, to ../node_modules first, then ./.types; @lumpcode/* get no paths entry', async () => {
        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));

        const paths = (await readTsconfig()).compilerOptions.paths ?? {};
        expect(paths).toEqual({ lumpcode: ['../node_modules/lumpcode', './.types/lumpcode'] });
    });

    it('TC3 omits types: ["node"] when @types/node does not resolve from the project', async () => {
        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));
        expect((await readTsconfig()).compilerOptions.types ?? []).not.toContain('node');
    });

    it('TC4 sets types: ["node"] when @types/node resolves from the project', async () => {
        const typesNodeDir = path.join(projectRoot, 'node_modules', '@types', 'node');
        await fs.mkdir(typesNodeDir, { recursive: true });
        await fs.writeFile(
            path.join(typesNodeDir, 'package.json'),
            `${JSON.stringify({ name: '@types/node', version: '22.0.0', types: 'index.d.ts' })}\n`,
            'utf-8',
        );
        await fs.writeFile(path.join(typesNodeDir, 'index.d.ts'), 'export {};\n', 'utf-8');

        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));
        expect((await readTsconfig()).compilerOptions.types).toEqual(['node']);
    });

    it('TC5 never modifies an existing .lumpcode/tsconfig.json', async () => {
        const existing = '{ "compilerOptions": { "strict": false } }\n';
        await fs.writeFile(tsconfigPath, existing, 'utf-8');

        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));
        expect(await fs.readFile(tsconfigPath, 'utf-8')).toBe(existing);
    });

    it('TC6 writes the same tsconfig whether or not the project installed an authoring package', async () => {
        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));
        const withoutInstall = await fs.readFile(tsconfigPath, 'utf-8');
        await fs.rm(tsconfigPath);

        await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: '0.0.7' });
        expectOk(await ensureLumpcodeTsconfig({ projectRoot }));
        expect(await fs.readFile(tsconfigPath, 'utf-8')).toBe(withoutInstall);
    });
});
