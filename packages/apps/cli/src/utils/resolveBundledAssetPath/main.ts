import * as fs from 'node:fs';
import * as path from 'node:path';

/** Resolves a path to CLI-shipped assets (schemas, presets) in the ncc bundle or dev source layout. */
export function resolveBundledAssetPath(
    callerDir: string,
    bundledRelativePath: string,
    devSourceRelativePath: string,
): string {
    const bundled = path.join(callerDir, bundledRelativePath);
    return fs.existsSync(bundled) ? bundled : path.join(callerDir, devSourceRelativePath);
}
