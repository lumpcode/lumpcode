import type { Failure, Success } from '@lumpcode/core';

/**
 * Owns `.lumpcode/.types/`: copies `package.json` and `.d.ts` files of the covered packages from
 * `LUMPCODE_LIBRARY_DIR`, keyed by `.lumpcode/.types/.version`, and the root `.gitignore` line.
 */
export async function writeAuthoringTypes(_input: { projectRoot: string }): Promise<Success<void> | Failure<string>> {
    throw new Error('writeAuthoringTypes: not implemented');
}

/** Writes `.lumpcode/tsconfig.json` only when it is missing. */
export async function ensureLumpcodeTsconfig(_input: { projectRoot: string }): Promise<Success<void> | Failure<string>> {
    throw new Error('ensureLumpcodeTsconfig: not implemented');
}
