import path from 'node:path';

import { pathExists } from '@lumpcode/core';

import { CLI_VERSION } from '../cliVersion';
import { resolveInstalledPresetsDir } from '../ensurePresetCommandsInstalled';

/** Bundled presets that were removed, with the message a lump still naming one fails with. */
const REMOVED_PRESETS = new Map<string, string>([
  ['cursor', "The cursor preset was removed in 0.12.0: use command: 'grok' instead. See https://www.lumpcode.com/docs/reference/migrate-0-12"],
]);

/** The load failure for a removed preset tag, or undefined when the tag was never removed. */
export function removedPresetMessage(command: string): string | undefined {
  return REMOVED_PRESETS.get(command);
}

export async function getCommandPath(
  command: string,
  /** Without `localConfigFolderPath`, project commands are not looked up (no project tree to read). */
  params: { localConfigFolderPath?: string; globalConfigFolderPath: string },
) {
  const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath: params.globalConfigFolderPath, version: CLI_VERSION });
  const candidates = [
    ...(params.localConfigFolderPath === undefined
      ? []
      : [
          path.join(params.localConfigFolderPath, 'commands', command + '.ts'),
          path.join(params.localConfigFolderPath, 'commands', command + '.js'),
        ]),
    path.join(params.globalConfigFolderPath, 'commands', command + '.ts'),
    path.join(params.globalConfigFolderPath, 'commands', command + '.js'),
    path.join(presetsDir, command + '.js'),
  ];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return candidates[candidates.length - 1];
}
