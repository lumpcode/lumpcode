import * as path from 'node:path';

import { failure, type Failure, success, type Success } from '@lumpcode/core';

import type { LocalConfig } from '../../types/LocalConfig';
import { formatZodIssues, localJsonConfigSchema } from '../projectLocalConfigSchema';
import { readJsonFile } from '../readJsonFile';

const MISSING_HINT =
    'Missing .lumpcode/local.json. Run `lumpcode setup` or `lumpcode project-setup` to scaffold it, or create it with { "mode": "shared" | "dedicated" }.';

export const LOCAL_CONFIG_FILE_NAME = 'local.json';

/** Keys `local.json` may still hold that 0.12.0 removed: accepted, stripped, reported to `onIgnoredKey`. */
export type IgnoredLocalJsonKey = 'workspaceStrategy';

/**
 * Strict-validate `.lumpcode/local.json`.
 * Primary branch is optional here; merged presence is enforced by `readProjectLocalConfig`.
 * `workspaceStrategy` (removed in 0.12.0) is stripped and reported to `onIgnoredKey`.
 */
export async function readLocalConfig(input: {
    localConfigFolderPath: string;
    onIgnoredKey?: (key: IgnoredLocalJsonKey) => void;
}): Promise<Success<LocalConfig> | Failure<string>> {
    const filePath = path.join(input.localConfigFolderPath, LOCAL_CONFIG_FILE_NAME);

    const readResult = await readJsonFile<unknown>({
        filePath,
        missingFileFailure: MISSING_HINT,
    });
    if (!readResult.success) {
        return readResult;
    }

    const validated = localJsonConfigSchema.safeParse(readResult.data);
    if (!validated.success) {
        return failure(`Invalid .lumpcode/local.json: ${formatZodIssues(validated.error)}`);
    }

    const { workspaceStrategy, ...data } = validated.data;
    if (workspaceStrategy !== undefined) input.onIgnoredKey?.('workspaceStrategy');

    return success(data);
}
