import * as path from 'node:path';

import { failure, Failure, type Logger, pathExists, success, Success } from "@lumpcode/core";
import { decision } from '../decision';
import { resolveImportable } from '../resolveImportable';
import { LumpJsConfig } from '../../types';
import { lumpDirPath } from '../lumpDirPath';
import { validateLumpJsConfigFields } from '../validateLumpJsConfigFields';

export const JSON_LUMP_CONFIG_REMOVED =
    'JSON lump configs were removed in 0.12.0: rewrite config.json as config.ts. See https://www.lumpcode.com/docs/reference/migrate-0-12';

export async function getJsConfigFromLumpName(input: {
    lumpName: string;
    localConfigFolderPath: string;
    /** Receives the removed-field warnings (once per field and lump per process). */
    logger?: Logger;
}): Promise<Success<LumpJsConfig> | Failure<string>> {
    const { lumpName, localConfigFolderPath } = input;
    const lumpDir = lumpDirPath({ localConfigFolderPath, lumpName });
    const lumpConfigJsonPath = path.join(lumpDir, 'config.json');
    const lumpConfigJsPath = path.join(lumpDir, 'config.js');
    const lumpConfigTsPath = path.join(lumpDir, 'config.ts');

    const [jsonConfigExists, jsConfigExists, tsConfigExists] = await Promise.all(
        [lumpConfigJsonPath, lumpConfigJsPath, lumpConfigTsPath].map(pathExists),
    );

    if (!jsConfigExists && !tsConfigExists) {
        if (jsonConfigExists) return failure(JSON_LUMP_CONFIG_REMOVED);
        return failure(`No config.ts or config.js in ${lumpDir}`);
    }

    const jsConfigResolution = await decision([
        [
            () => tsConfigExists,
            async () => {
                const tsConfigResult = await resolveImportable<LumpJsConfig>(lumpConfigTsPath, 'default');
                if (!tsConfigResult.success) return tsConfigResult;
                return success(tsConfigResult.data);
            },
        ],
        [
            () => jsConfigExists,
            async () => {
                const jsConfigResult = await resolveImportable<LumpJsConfig>(lumpConfigJsPath, 'default');
                if (!jsConfigResult.success) return jsConfigResult
                return success(jsConfigResult.data);
            }
        ],
    ]);

    if (!jsConfigResolution.success) return jsConfigResolution;

    return validateLumpJsConfigFields({ config: jsConfigResolution.data, lumpName, localConfigFolderPath, logger: input.logger });
}
