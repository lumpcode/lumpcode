import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { resolveBundledAssetPath } from '../resolveBundledAssetPath';

import { installPresetCommands } from './installPresetCommands.mjs';

export { installPresetCommands, listBundledPresetCommandNames, resolveGlobalConfigFolderPath, resolveInstalledPresetsDir, resolveNpmBundlePresetsDir } from './installPresetCommands.mjs';

export async function ensurePresetCommandsInstalled({
    globalConfigFolderPath,
    bundlePresetsDir = resolveBundledAssetPath(__dirname, 'presets/commands', '../../presets/commands'),
    version = CLI_VERSION,
    overwrite = false,
}: {
    globalConfigFolderPath: string;
    bundlePresetsDir?: string;
    version?: string;
    overwrite?: boolean;
}): Promise<Success<void> | Failure<string>> {
    try {
        const result = await installPresetCommands({
            bundlePresetsDir,
            globalConfigFolderPath,
            version,
            overwrite,
        });

        if (!result.installed) {
            return failure(`Failed to install preset command modules: ${result.reason ?? 'unknown'}`);
        }

        return success(undefined);
    } catch (error) {
        return failure(`Failed to install preset command modules: ${error}`);
    }
}
