import type { Failure, Success } from '@lumpcode/core';

/** Packages a lump can import with only `npm i -g lumpcode` (subpaths included). Single owner of the list. */
export const AUTHORING_PACKAGES = [
    'lumpcode',
    '@lumpcode/recipes',
    '@lumpcode/cli-utils',
    '@lumpcode/cli-types',
    '@lumpcode/core',
] as const;

export type AuthoringPackageName = (typeof AUTHORING_PACKAGES)[number];

/** Which copy of a covered package an import uses: the project's install or the one installed with `lumpcode`. */
export type AuthoringPackageSource = {
    name: AuthoringPackageName;
    source: 'project' | 'lumpcode';
    version: string;
    /** Absolute path of the resolved entry file. */
    resolvedPath: string;
};

/**
 * Project-first resolution of a covered specifier imported by `importerPath`; falls back to
 * `LUMPCODE_LIBRARY_DIR`. Fails for a non-covered specifier and when no copy exists.
 */
export function resolveAuthoringPackage(_input: {
    specifier: string;
    importerPath: string;
}): Success<AuthoringPackageSource> | Failure<string> {
    throw new Error('resolveAuthoringPackage: not implemented');
}
