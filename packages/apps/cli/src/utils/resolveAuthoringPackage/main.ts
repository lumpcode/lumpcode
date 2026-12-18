import * as fs from 'node:fs';
import nodeModule from 'node:module';
import * as path from 'node:path';

import { failure, success, type Failure, type Success } from '@lumpcode/core';

/**
 * Authoring packages, subpaths included. Single owner of the list. Only `lumpcode` falls back to
 * `LUMPCODE_LIBRARY_DIR`; the scoped packages resolve from the project only.
 */
export const AUTHORING_PACKAGES = [
    'lumpcode',
    '@lumpcode/recipes',
    '@lumpcode/cli-utils',
    '@lumpcode/cli-types',
    '@lumpcode/core',
] as const;

export type AuthoringPackageName = (typeof AUTHORING_PACKAGES)[number];

/** Which copy of an authoring package an import uses: the project's install or the one installed with `lumpcode`. */
export type AuthoringPackageSource = {
    name: AuthoringPackageName;
    source: 'project' | 'lumpcode';
    version: string;
    /** Absolute path of the resolved entry file. */
    resolvedPath: string;
};

/** Set by the `lumpcode` bin to its own package folder; inherited by the worker processes and every child. */
export const LUMPCODE_LIBRARY_DIR_ENV = 'LUMPCODE_LIBRARY_DIR';

/** The folder of the `lumpcode` install that started this CLI, or `undefined` (e.g. `@lumpcode/cli`'s own bin). */
export function lumpcodeLibraryDir(): string | undefined {
    const value = process.env[LUMPCODE_LIBRARY_DIR_ENV]?.trim();
    return value ? path.resolve(value) : undefined;
}

/** `@lumpcode/recipes/schemas/x.json` → `@lumpcode/recipes`; `undefined` for a specifier that is not an authoring package. */
export function authoringPackageNameOf(specifier: string): AuthoringPackageName | undefined {
    return AUTHORING_PACKAGES.find((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** Cheap pre-filter for bundlers (Go regex syntax compatible); confirm with `authoringPackageNameOf`. */
export const AUTHORING_SPECIFIER_FILTER = /^(?:lumpcode|@lumpcode\/[^/]+)(?:\/.*)?$/;

const INSTALL_LUMPCODE_MESSAGE =
    'Cannot import lumpcode: install lumpcode (npm i -g lumpcode), or add it to the project.';

function importFromLumpcodeMessage(specifier: string, name: AuthoringPackageName): string {
    return `Cannot import ${specifier}: import from lumpcode instead, or add ${name} to the project.`;
}

/** Node resolution from `fromPath` (walks up through hoisted `node_modules`, honours `exports`). */
function tryNodeResolve(fromPath: string, specifier: string): string | undefined {
    try {
        // Called through the module object: ncc rewrites a bare `createRequire(x)` into its
        // own bundle require, which ignores `fromPath` and never finds a project or library copy.
        return nodeModule.createRequire(fromPath).resolve(specifier);
    } catch {
        return undefined;
    }
}

/** Version from the nearest `package.json` named `name` above `resolvedPath`. */
function readOwningPackageVersion(resolvedPath: string, name: string): string {
    let current = path.dirname(resolvedPath);
    while (true) {
        const candidate = path.join(current, 'package.json');
        try {
            const pkg = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as { name?: unknown; version?: unknown };
            if (pkg.name === name && typeof pkg.version === 'string') return pkg.version;
        } catch {
            // keep walking up
        }
        const parent = path.dirname(current);
        if (parent === current) return 'unknown';
        current = parent;
    }
}

/**
 * Project-first resolution of an authoring specifier imported by `importerPath`. Only `lumpcode` falls
 * back to `LUMPCODE_LIBRARY_DIR`. Fails for another specifier and when no copy exists.
 */
export function resolveAuthoringPackage(input: {
    specifier: string;
    importerPath: string;
}): Success<AuthoringPackageSource> | Failure<string> {
    const { specifier, importerPath } = input;
    const name = authoringPackageNameOf(specifier);
    if (!name) {
        return failure(
            `Cannot import ${specifier} as a Lumpcode authoring package: expected one of ${AUTHORING_PACKAGES.join(', ')}.`,
        );
    }

    const fromProject = tryNodeResolve(importerPath, specifier);
    if (fromProject) {
        return success({
            name,
            source: 'project' as const,
            version: readOwningPackageVersion(fromProject, name),
            resolvedPath: fromProject,
        });
    }

    if (name !== 'lumpcode') {
        return failure(importFromLumpcodeMessage(specifier, name));
    }

    const libraryDir = lumpcodeLibraryDir();
    if (libraryDir) {
        // Self-reference from the library's own package.json: resolves through its `exports`.
        const fromLibrary = tryNodeResolve(path.join(libraryDir, 'package.json'), specifier);
        if (fromLibrary) {
            return success({
                name,
                source: 'lumpcode' as const,
                version: readOwningPackageVersion(fromLibrary, name),
                resolvedPath: fromLibrary,
            });
        }
    }
    return failure(INSTALL_LUMPCODE_MESSAGE);
}
