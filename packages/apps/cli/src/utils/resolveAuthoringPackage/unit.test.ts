import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    EXPECTED_AUTHORING_PACKAGES,
    createFakeLumpcodeLibrary,
    importFromLumpcodeMessage,
    INSTALL_LUMPCODE_MESSAGE,
    isRealPathInside,
    SCOPED_AUTHORING_PACKAGES,
    withLumpcodeLibraryDir,
    writeProjectAuthoringPackage,
} from '../../testing/authoringLibraryFixtures';
import { AUTHORING_PACKAGES, resolveAuthoringPackage, type AuthoringPackageSource } from './main';

function assertSuccess(result: Awaited<ReturnType<typeof resolveAuthoringPackage>>): AuthoringPackageSource {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error(`expected success: ${result.data}`);
    return result.data;
}

function assertFailure(result: Awaited<ReturnType<typeof resolveAuthoringPackage>>): string {
    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    return result.data;
}

describe.skip('resolveAuthoringPackage', () => {
    let root: string;
    let projectRoot: string;
    let importerPath: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-resolve-authoring-'));
        projectRoot = path.join(root, 'project');
        importerPath = path.join(projectRoot, '.lumpcode', 'lumps', 'my-lump', 'config.ts');
        await fs.mkdir(path.dirname(importerPath), { recursive: true });
        await fs.writeFile(importerPath, 'export default {};\n', 'utf-8');
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    it('RA1 tracks exactly lumpcode and the four @lumpcode authoring packages', () => {
        expect([...AUTHORING_PACKAGES].sort()).toEqual([...EXPECTED_AUTHORING_PACKAGES].sort());
    });

    it('RA2 uses the project copy when the importer resolves it (hoisted node_modules above the lump)', async () => {
        await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: '0.0.7' });

        await withLumpcodeLibraryDir(undefined, async () => {
            const resolved = assertSuccess(
                await resolveAuthoringPackage({ specifier: '@lumpcode/recipes', importerPath }),
            );
            expect(resolved).toMatchObject({ name: '@lumpcode/recipes', source: 'project', version: '0.0.7' });
            expect(path.isAbsolute(resolved.resolvedPath)).toBe(true);
            expect(
                await isRealPathInside(resolved.resolvedPath, path.join(projectRoot, 'node_modules', '@lumpcode', 'recipes')),
            ).toBe(true);
        });
    });

    it('RA3 keeps the project copy when LUMPCODE_LIBRARY_DIR is also set', async () => {
        await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/cli-utils', version: '0.0.3' });
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            const resolved = assertSuccess(
                await resolveAuthoringPackage({ specifier: '@lumpcode/cli-utils', importerPath }),
            );
            expect(resolved).toMatchObject({ name: '@lumpcode/cli-utils', source: 'project', version: '0.0.3' });
            expect(await isRealPathInside(resolved.resolvedPath, libraryDir)).toBe(false);
        });
    });

    it.each(SCOPED_AUTHORING_PACKAGES)(
        'RA4 never serves %s from LUMPCODE_LIBRARY_DIR, even though the lumpcode install contains it',
        async (specifier) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });

            await withLumpcodeLibraryDir(libraryDir, async () => {
                const message = assertFailure(await resolveAuthoringPackage({ specifier, importerPath }));
                expect(message).toBe(importFromLumpcodeMessage(specifier));
            });
        },
    );

    it('RA5 resolves the lumpcode package itself from LUMPCODE_LIBRARY_DIR', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            const resolved = assertSuccess(await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath }));
            expect(resolved).toMatchObject({ name: 'lumpcode', source: 'lumpcode', version: '0.0.9' });
            expect(await isRealPathInside(resolved.resolvedPath, libraryDir)).toBe(true);
            expect(await isRealPathInside(resolved.resolvedPath, path.join(libraryDir, 'node_modules'))).toBe(false);
        });
    });

    it('RA6 uses a project install of lumpcode over LUMPCODE_LIBRARY_DIR', async () => {
        await writeProjectAuthoringPackage({ root: projectRoot, name: 'lumpcode', version: '0.0.5' });
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            const resolved = assertSuccess(await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath }));
            expect(resolved).toMatchObject({ name: 'lumpcode', source: 'project', version: '0.0.5' });
        });
    });

    it('RA7 resolves a @lumpcode subpath from the project only, reporting the owning package', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });
        const specifier = '@lumpcode/recipes/schemas/backlogDesc.schema.json';

        await withLumpcodeLibraryDir(libraryDir, async () => {
            expect(assertFailure(await resolveAuthoringPackage({ specifier, importerPath }))).toBe(
                importFromLumpcodeMessage(specifier),
            );

            await writeProjectAuthoringPackage({ root: projectRoot, name: '@lumpcode/recipes', version: '0.0.7' });
            const fromProject = assertSuccess(await resolveAuthoringPackage({ specifier, importerPath }));
            expect(fromProject).toMatchObject({ name: '@lumpcode/recipes', source: 'project', version: '0.0.7' });
            expect(fromProject.resolvedPath.endsWith(path.join('schemas', 'backlogDesc.schema.json'))).toBe(true);
        });
    });

    it('RA8 reads the version from the resolved copy, not from the CLI', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '3.2.1' });

        await withLumpcodeLibraryDir(libraryDir, async () => {
            const resolved = assertSuccess(await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath }));
            expect(resolved.version).toBe('3.2.1');
        });
    });

    it('RA9 with no project copy and LUMPCODE_LIBRARY_DIR unset: install message for lumpcode, import-from-lumpcode for @lumpcode/*', async () => {
        await withLumpcodeLibraryDir(undefined, async () => {
            expect(assertFailure(await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath }))).toBe(
                INSTALL_LUMPCODE_MESSAGE,
            );
            for (const specifier of ['@lumpcode/recipes', '@lumpcode/recipes/schemas/backlogDesc.schema.json']) {
                const message = assertFailure(await resolveAuthoringPackage({ specifier, importerPath }));
                expect(message).toBe(importFromLumpcodeMessage(specifier));
            }
        });
    });

    it('RA10 fails with the install message when LUMPCODE_LIBRARY_DIR has no lumpcode entry', async () => {
        const emptyLibrary = path.join(root, 'empty-lumpcode');
        await fs.mkdir(emptyLibrary, { recursive: true });
        await fs.writeFile(
            path.join(emptyLibrary, 'package.json'),
            `${JSON.stringify({ name: 'lumpcode', version: '0.0.9', exports: { '.': './dist/index.js' } })}\n`,
            'utf-8',
        );

        await withLumpcodeLibraryDir(emptyLibrary, async () => {
            const message = assertFailure(await resolveAuthoringPackage({ specifier: 'lumpcode', importerPath }));
            expect(message).toBe(INSTALL_LUMPCODE_MESSAGE);
        });
    });

    it.each(['lodash', '@lumpcode/dashboard', '@lumpcode/cli', 'lumpcode-extra', '@lumpcode/recipes-extra', './helper'])(
        'RA11 rejects %s, which is not an authoring package',
        async (specifier) => {
            const { libraryDir } = await createFakeLumpcodeLibrary({ parentDir: root, version: '0.0.9' });
            await withLumpcodeLibraryDir(libraryDir, async () => {
                const message = assertFailure(await resolveAuthoringPackage({ specifier, importerPath }));
                expect(message).toContain(specifier);
                expect(message).not.toBe(INSTALL_LUMPCODE_MESSAGE);
                expect(message).not.toBe(importFromLumpcodeMessage(specifier));
            });
        },
    );
});
