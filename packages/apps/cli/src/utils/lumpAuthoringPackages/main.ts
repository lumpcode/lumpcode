import * as path from 'node:path';

import { CLI_VERSION } from '../cliVersion';
import { lumpDirPath } from '../lumpDirPath';
import type { AuthoringPackageSource } from '../resolveAuthoringPackage';
import { authoringPackagesUsedBy } from '../transpileTypeScriptToCachedMjs';

/** What `lump-plan --json` reports per authoring package. */
export type AuthoringPackageEntry = Pick<AuthoringPackageSource, 'name' | 'source' | 'version'>;

/**
 * Authoring packages the lump's `config.ts` / `config.js` (and every file it bundles) imported when it was last
 * loaded in this process. Empty when the config was not transpiled. Reads the transpile result only.
 */
export function lumpAuthoringPackages(input: {
    localConfigFolderPath: string;
    lumpName: string;
}): AuthoringPackageEntry[] {
    const lumpDir = lumpDirPath({ localConfigFolderPath: input.localConfigFolderPath, lumpName: input.lumpName });
    for (const fileName of ['config.ts', 'config.js']) {
        const used = authoringPackagesUsedBy(path.join(lumpDir, fileName));
        if (used) {
            return used
                .map(({ name, source, version }) => ({ name, source, version }))
                .sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source));
        }
    }
    return [];
}

export function formatAuthoringPackageLine(entry: AuthoringPackageEntry): string {
    const where = entry.source === 'project' ? 'project' : 'installed with lumpcode';
    return `authoring: ${entry.name} ${entry.version} (${where})`;
}

/** One warning per project copy whose version differs from the running CLI. */
export function authoringVersionWarnings(entries: AuthoringPackageEntry[]): string[] {
    return entries
        .filter((entry) => entry.source === 'project' && entry.version !== CLI_VERSION)
        .map(
            (entry) =>
                `${entry.name} ${entry.version} from the project differs from CLI ${CLI_VERSION}. Update it, or remove it to use the copy installed with lumpcode.`,
        );
}

const warnedLumps = new Set<string>();

/** The version warnings for a lump, once per lump per long-lived process (orchestrator, executor). */
export function authoringVersionWarningsOncePerProcess(input: {
    localConfigFolderPath: string;
    lumpName: string;
}): string[] {
    const key = `${path.resolve(input.localConfigFolderPath)}\u0000${input.lumpName}`;
    if (warnedLumps.has(key)) return [];
    const warnings = authoringVersionWarnings(lumpAuthoringPackages(input));
    if (warnings.length > 0) warnedLumps.add(key);
    return warnings;
}
