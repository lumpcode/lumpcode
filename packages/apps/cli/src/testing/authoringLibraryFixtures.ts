import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import cliPackageJson from '../../package.json';

/** Version of the running CLI (what the authoring version warning compares against). */
export const CLI_VERSION: string = cliPackageJson.version;

export const LUMPCODE_LIBRARY_DIR_ENV = 'LUMPCODE_LIBRARY_DIR';

/**
 * The five authoring packages `lump-plan` reports. Only `lumpcode` comes with `npm i -g lumpcode`;
 * the four scoped ones resolve from a project install only.
 */
export const EXPECTED_AUTHORING_PACKAGES = [
    'lumpcode',
    '@lumpcode/recipes',
    '@lumpcode/cli-utils',
    '@lumpcode/cli-types',
    '@lumpcode/core',
] as const;

export const SCOPED_AUTHORING_PACKAGES = EXPECTED_AUTHORING_PACKAGES.filter((name) => name !== 'lumpcode');

/** Failure for `lumpcode` with no project copy and no `LUMPCODE_LIBRARY_DIR` copy. */
export const INSTALL_LUMPCODE_MESSAGE =
    'Cannot import lumpcode: install lumpcode (npm i -g lumpcode), or add it to the project.';

/** Failure for a `@lumpcode/*` specifier (subpaths included) with no project copy. */
export function importFromLumpcodeMessage(specifier: string): string {
    const packageName = specifier.split('/').slice(0, 2).join('/');
    return `Cannot import ${specifier}: import from lumpcode instead, or add ${packageName} to the project.`;
}

/** `@lumpcode/recipes` → `recipesMarker`, `lumpcode` → `lumpcodeMarker`. One unique export per fake package. */
export function fakeMarkerExportName(packageName: string): string {
    const base = packageName.replace(/^@lumpcode\//, '');
    const camel = base.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    return `${camel}Marker`;
}

async function writeFile(filePath: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf-8');
}

/**
 * Writes a minimal ESM package at `packageDir`: `package.json` (with `exports`), `index.js`, `index.d.ts`.
 * `index.js` exports `<name>Marker = marker`; `@lumpcode/recipes` also exports `retryUntilGreen`
 * and ships `schemas/backlogDesc.schema.json`; `@lumpcode/cli-utils` also exports `defineConfig`.
 */
export async function writeFakeAuthoringPackage(input: {
    packageDir: string;
    name: string;
    version: string;
    marker: string;
}): Promise<void> {
    const { packageDir, name, version, marker } = input;
    const markerName = fakeMarkerExportName(name);
    const exportsField: Record<string, unknown> = {
        '.': { types: './index.d.ts', default: './index.js' },
        './package.json': './package.json',
    };
    const jsLines = [`export const ${markerName} = ${JSON.stringify(marker)};`];
    const dtsLines = [`export declare const ${markerName}: string;`];

    if (name === '@lumpcode/recipes') {
        exportsField['./schemas/backlogDesc.schema.json'] = './schemas/backlogDesc.schema.json';
        jsLines.push(`export function retryUntilGreen() { return ${JSON.stringify(marker)}; }`);
        dtsLines.push('export declare function retryUntilGreen(): string;');
        await writeFile(
            path.join(packageDir, 'schemas', 'backlogDesc.schema.json'),
            `${JSON.stringify({ title: `${name} ${version}` })}\n`,
        );
    }
    if (name === '@lumpcode/cli-utils') {
        jsLines.push('export function defineConfig(config) { return config; }');
        dtsLines.push('export declare function defineConfig<T>(config: T): T;');
    }

    await writeFile(
        path.join(packageDir, 'package.json'),
        `${JSON.stringify({ name, version, type: 'module', types: './index.d.ts', exports: exportsField }, null, 2)}\n`,
    );
    await writeFile(path.join(packageDir, 'index.js'), `${jsLines.join('\n')}\n`);
    await writeFile(path.join(packageDir, 'index.d.ts'), `${dtsLines.join('\n')}\n`);
}

/** Writes `<root>/node_modules/<name>/` as a project (or hoisted) install of one authoring package. */
export async function writeProjectAuthoringPackage(input: {
    root: string;
    name: string;
    version: string;
    marker?: string;
}): Promise<string> {
    const packageDir = path.join(input.root, 'node_modules', ...input.name.split('/'));
    await writeFakeAuthoringPackage({
        packageDir,
        name: input.name,
        version: input.version,
        marker: input.marker ?? `project-${input.name}-${input.version}`,
    });
    return packageDir;
}

/**
 * Builds a fake installed `lumpcode` package folder (what `LUMPCODE_LIBRARY_DIR` points at):
 * `<parentDir>/lumpcode/` re-exports `@lumpcode/cli-utils` and `@lumpcode/recipes`, with the four
 * scoped packages under its own `node_modules/`. Every package is at `version`; markers default to
 * `library-<name>-<version>`.
 */
export async function createFakeLumpcodeLibrary(input: {
    parentDir: string;
    version: string;
    folderName?: string;
}): Promise<{ libraryDir: string; markerFor: (packageName: string) => string }> {
    const libraryDir = path.join(input.parentDir, input.folderName ?? 'lumpcode');
    const markerFor = (packageName: string) => `library-${packageName}-${input.version}`;

    for (const name of SCOPED_AUTHORING_PACKAGES) {
        await writeFakeAuthoringPackage({
            packageDir: path.join(libraryDir, 'node_modules', ...name.split('/')),
            name,
            version: input.version,
            marker: markerFor(name),
        });
    }

    const lumpcodeMarker = fakeMarkerExportName('lumpcode');
    await writeFile(
        path.join(libraryDir, 'package.json'),
        `${JSON.stringify(
            {
                name: 'lumpcode',
                version: input.version,
                type: 'module',
                main: './dist/index.js',
                types: './dist/index.d.ts',
                exports: {
                    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                    './package.json': './package.json',
                },
            },
            null,
            2,
        )}\n`,
    );
    await writeFile(
        path.join(libraryDir, 'dist', 'index.js'),
        [
            "export * from '@lumpcode/cli-utils';",
            "export * from '@lumpcode/recipes';",
            `export const ${lumpcodeMarker} = ${JSON.stringify(markerFor('lumpcode'))};`,
            '',
        ].join('\n'),
    );
    await writeFile(
        path.join(libraryDir, 'dist', 'index.d.ts'),
        [
            "export * from '@lumpcode/cli-utils';",
            "export * from '@lumpcode/recipes';",
            `export declare const ${lumpcodeMarker}: string;`,
            '',
        ].join('\n'),
    );
    await writeFile(path.join(libraryDir, 'bin', 'lumpcode.js'), '#!/usr/bin/env node\n');

    return { libraryDir, markerFor };
}

/** Sets `LUMPCODE_LIBRARY_DIR` (or deletes it for `undefined`) for the duration of `fn`, then restores it. */
export async function withLumpcodeLibraryDir<T>(libraryDir: string | undefined, fn: () => Promise<T>): Promise<T> {
    const previous = process.env[LUMPCODE_LIBRARY_DIR_ENV];
    if (libraryDir === undefined) {
        delete process.env[LUMPCODE_LIBRARY_DIR_ENV];
    } else {
        process.env[LUMPCODE_LIBRARY_DIR_ENV] = libraryDir;
    }
    try {
        return await fn();
    } finally {
        if (previous === undefined) {
            delete process.env[LUMPCODE_LIBRARY_DIR_ENV];
        } else {
            process.env[LUMPCODE_LIBRARY_DIR_ENV] = previous;
        }
    }
}

/** True when `child` is `parent` or inside it, comparing real paths (macOS `/var` → `/private/var`). */
export async function isRealPathInside(child: string, parent: string): Promise<boolean> {
    const [realChild, realParent] = await Promise.all([fs.realpath(child), fs.realpath(parent)]);
    const relative = path.relative(realParent, realChild);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
