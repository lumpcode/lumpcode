import * as fs from 'node:fs';
import * as path from 'node:path';

import { type Failure, failure, type Success, success } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { installPresetCommands } from './installPresetCommands.mjs';

export { installPresetCommands, listBundledPresetCommandNames, resolveInstalledPresetsDir } from './installPresetCommands.mjs';

/** Presets beside the ncc bundle (`dist/presets/commands`), else the dev source tree. */
function defaultBundlePresetsDir(): string {
  const bundled = path.join(__dirname, 'presets/commands');
  return fs.existsSync(bundled) ? bundled : path.join(__dirname, '../../presets/commands');
}

export async function ensurePresetCommandsInstalled({
  globalConfigFolderPath,
  bundlePresetsDir = defaultBundlePresetsDir(),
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
