import type { Failure, Success } from '@lumpcode/core';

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

/**
 * Project-first resolution of an authoring specifier imported by `importerPath`. Only `lumpcode` falls
 * back to `LUMPCODE_LIBRARY_DIR`. Fails for another specifier and when no copy exists.
 */
export function resolveAuthoringPackage(_input: {
    specifier: string;
    importerPath: string;
}): Success<AuthoringPackageSource> | Failure<string> {
    throw new Error('resolveAuthoringPackage: not implemented');
}
