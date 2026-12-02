import path from "node:path";

import type { Logger } from "@lumpcode/core";

import { getFirstExistingPath } from "../getFirstExistingPath";

/** Bundled presets that still resolve, with the warning shown once per process when one is used. */
const DEPRECATED_PRESETS: Record<string, string> = {
    cursor: 'The "cursor" preset is deprecated: the Cursor CLI is now Grok Build. Install the grok CLI and use command: \'grok\'. The cursor preset is removed in 0.12.0.',
};

const warnedPresets = new Set<string>();

export async function getCommandPath(
    command: string,
    params: { localConfigFolderPath: string; globalConfigFolderPath: string; logger?: Logger },
) {
    const presetPath = path.join(params.globalConfigFolderPath, 'commands', 'presets', command + '.js');
    const resolved = await getFirstExistingPath([
        path.join(params.localConfigFolderPath, 'commands', command + '.ts'),
        path.join(params.localConfigFolderPath, 'commands', command + '.js'),
        path.join(params.globalConfigFolderPath, 'commands', command + '.ts'),
        path.join(params.globalConfigFolderPath, 'commands', command + '.js'),
        presetPath,
    ]);
    const deprecation = DEPRECATED_PRESETS[command];
    if (deprecation !== undefined && resolved === presetPath && params.logger && !warnedPresets.has(command)) {
        warnedPresets.add(command);
        params.logger.warn(deprecation);
    }
    return resolved;
}

/** Test-only: forget which deprecation warnings were shown. */
export function resetPresetDeprecationWarnings(): void {
    warnedPresets.clear();
}
