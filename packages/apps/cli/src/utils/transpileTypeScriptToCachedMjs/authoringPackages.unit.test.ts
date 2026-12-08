import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

import {
    CLI_VERSION,
    createFakeLumpcodeLibrary,
    withLumpcodeLibraryDir,
    writeProjectAuthoringPackage,
} from '../../testing/authoringLibraryFixtures';
import { readCacheMeta, withTsLumpProject } from '../../testing/tsLumpFixtures';
import { transpileTypeScriptToCachedMjs } from './main';

function assertSuccess<T>(result: { success: boolean; data?: T }): T {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error(`expected success: ${String(result.data)}`);
    return result.data as T;
}

async function importDefault(cachedMjsPath: string): Promise<unknown> {
    const mod = await import(pathToFileURL(cachedMjsPath).href);
    return mod.default;
}

/** True when the bundled output imports from inside `dir` (raw or real path, plain or file URL). */
async function outputReferencesDir(outSource: string, dir: string): Promise<boolean> {
    const real = await fs.realpath(dir);
    return [dir, real, pathToFileURL(dir).href, pathToFileURL(real).href].some((candidate) =>
        outSource.includes(candidate),
    );
}

function bareImportPattern(specifier: string): RegExp {
    const escaped = specifier.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return new RegExp(`from\\s*["']${escaped}["']|import\\(\\s*["']${escaped}["']\\s*\\)`);
}

const RECIPES_CONFIG = [
    "import { recipesMarker, retryUntilGreen } from '@lumpcode/recipes';",
    'export default { recipesMarker, fromFn: retryUntilGreen() };',
    '',
].join('\n');

describe.skip('transpileTypeScriptToCachedMjs — authoring packages', () => {
    it('TA1 runs a config.ts that imports @lumpcode/recipes from LUMPCODE_LIBRARY_DIR when the project has no node_modules', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            // The library sits beside the project, never in a node_modules the lump walks up through.
            const { libraryDir, markerFor } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).not.toMatch(bareImportPattern('@lumpcode/recipes'));
                expect(await outputReferencesDir(outSource, libraryDir)).toBe(true);
                // Still external: the library code is imported, not inlined.
                expect(outSource).not.toContain(markerFor('@lumpcode/recipes'));

                expect(await importDefault(outPath)).toEqual({
                    recipesMarker: markerFor('@lumpcode/recipes'),
                    fromFn: markerFor('@lumpcode/recipes'),
                });
            });
        });
    });

    it('TA2 runs `import { defineConfig, retryUntilGreen } from "lumpcode"` from LUMPCODE_LIBRARY_DIR', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir, markerFor } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(
                sourcePath,
                [
                    "import { defineConfig, retryUntilGreen, lumpcodeMarker } from 'lumpcode';",
                    'export default defineConfig({ lumpcodeMarker, fromFn: retryUntilGreen() });',
                    '',
                ].join('\n'),
                'utf-8',
            );

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).not.toMatch(bareImportPattern('lumpcode'));
                expect(await outputReferencesDir(outSource, libraryDir)).toBe(true);
                expect(await importDefault(outPath)).toEqual({
                    lumpcodeMarker: markerFor('lumpcode'),
                    fromFn: markerFor('@lumpcode/recipes'),
                });
            });
        });
    });

    it('TA3 points covered imports in relative helpers (any file the lump reaches) at the library copy', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir, markerFor } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            await fs.writeFile(
                path.join(lumpDir, 'helper.ts'),
                "import { coreMarker } from '@lumpcode/core';\nexport default coreMarker;\n",
                'utf-8',
            );
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, "import helper from './helper';\nexport default { helper };\n", 'utf-8');

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).not.toMatch(bareImportPattern('@lumpcode/core'));
                expect(await importDefault(outPath)).toEqual({ helper: markerFor('@lumpcode/core') });
            });
        });
    });

    it('TA4 resolves a covered subpath import from LUMPCODE_LIBRARY_DIR', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(
                sourcePath,
                [
                    "import schema from '@lumpcode/recipes/schemas/backlogDesc.schema.json' with { type: 'json' };",
                    'export default schema;',
                    '',
                ].join('\n'),
                'utf-8',
            );

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).not.toMatch(bareImportPattern('@lumpcode/recipes/schemas/backlogDesc.schema.json'));
                expect(await outputReferencesDir(outSource, libraryDir)).toBe(true);
            });
        });
    });

    it('TA5 keeps the import bare when the project installed the package (project copy wins)', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: '0.0.7' });
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).toMatch(bareImportPattern('@lumpcode/recipes'));
                expect(await outputReferencesDir(outSource, libraryDir)).toBe(false);
            });
        });
    });

    it('TA6 leaves non-covered packages external and bare', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(
                sourcePath,
                "import leftPad from 'left-pad-not-installed';\nimport * as nodePath from 'node:path';\nexport default { leftPad, sep: nodePath.sep };\n",
                'utf-8',
            );

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const outPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                const outSource = await fs.readFile(outPath, 'utf-8');
                expect(outSource).toMatch(bareImportPattern('left-pad-not-installed'));
                expect(outSource).toMatch(bareImportPattern('node:path'));
                expect(await outputReferencesDir(outSource, libraryDir)).toBe(false);
            });
        });
    });

    it('TA7 fails with the install-lumpcode message when no copy exists and LUMPCODE_LIBRARY_DIR is unset', async () => {
        await withTsLumpProject(async ({ lumpDir }) => {
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            await withLumpcodeLibraryDir(undefined, async () => {
                const result = await transpileTypeScriptToCachedMjs(sourcePath);
                expect(result.success).toBe(false);
                if (result.success) throw new Error('unreachable');
                expect(result.data).toContain(
                    'Cannot import @lumpcode/recipes: install lumpcode (npm i -g lumpcode), or add it to the project.',
                );
            });
        });
    });

    it('TA8 reuses the cache while LUMPCODE_LIBRARY_DIR and the copies are unchanged', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            const buildSpy = vi.spyOn(esbuild, 'build');
            try {
                await withLumpcodeLibraryDir(libraryDir, async () => {
                    const first = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                    const second = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                    expect(second).toBe(first);
                });
                expect(buildSpy).toHaveBeenCalledTimes(1);
            } finally {
                buildSpy.mockRestore();
            }
        });
    });

    it('TA9 recompiles when LUMPCODE_LIBRARY_DIR changes (lumpcode upgraded or Node switched)', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const oldLibrary = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global-old'),
                version: '0.0.8',
            });
            const newLibrary = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global-new'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            const buildSpy = vi.spyOn(esbuild, 'build');
            try {
                const firstPath = await withLumpcodeLibraryDir(oldLibrary.libraryDir, async () =>
                    assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath)),
                );
                expect(await importDefault(firstPath)).toMatchObject({
                    recipesMarker: oldLibrary.markerFor('@lumpcode/recipes'),
                });

                const secondPath = await withLumpcodeLibraryDir(newLibrary.libraryDir, async () =>
                    assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath)),
                );
                expect(buildSpy).toHaveBeenCalledTimes(2);
                const secondSource = await fs.readFile(secondPath, 'utf-8');
                expect(await outputReferencesDir(secondSource, newLibrary.libraryDir)).toBe(true);
                expect(await outputReferencesDir(secondSource, oldLibrary.libraryDir)).toBe(false);
                expect(await importDefault(secondPath)).toMatchObject({
                    recipesMarker: newLibrary.markerFor('@lumpcode/recipes'),
                });
            } finally {
                buildSpy.mockRestore();
            }
        });
    });

    it('TA10 recompiles when a project copy appears after a library build', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            const buildSpy = vi.spyOn(esbuild, 'build');
            try {
                await withLumpcodeLibraryDir(libraryDir, async () => {
                    assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                    await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: '0.0.7' });
                    const secondPath = assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                    expect(await fs.readFile(secondPath, 'utf-8')).toMatch(bareImportPattern('@lumpcode/recipes'));
                });
                expect(buildSpy).toHaveBeenCalledTimes(2);
            } finally {
                buildSpy.mockRestore();
            }
        });
    });

    it('TA11 recompiles when the CLI version recorded with the cache entry differs from the running CLI', async () => {
        await withTsLumpProject(async ({ lumpDir, projectRoot }) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({
                parentDir: path.join(projectRoot, '.global'),
                version: '0.0.9',
            });
            const sourcePath = path.join(lumpDir, 'config.ts');
            await fs.writeFile(sourcePath, RECIPES_CONFIG, 'utf-8');

            const buildSpy = vi.spyOn(esbuild, 'build');
            try {
                await withLumpcodeLibraryDir(libraryDir, async () => {
                    assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));

                    // Simulate a cache written by an older CLI: the entry records the CLI version.
                    const metas = await readCacheMeta(projectRoot);
                    const configMeta = metas.find((entry) => entry.meta.sourcePath === sourcePath);
                    if (!configMeta) throw new Error('missing cache meta for config.ts');
                    const raw = await fs.readFile(configMeta.metaPath, 'utf-8');
                    expect(raw).toContain(JSON.stringify(CLI_VERSION));
                    await fs.writeFile(
                        configMeta.metaPath,
                        raw.split(JSON.stringify(CLI_VERSION)).join(JSON.stringify('0.0.0-older-cli')),
                        'utf-8',
                    );

                    assertSuccess(await transpileTypeScriptToCachedMjs(sourcePath));
                });
                expect(buildSpy).toHaveBeenCalledTimes(2);
            } finally {
                buildSpy.mockRestore();
            }
        });
    });
});
