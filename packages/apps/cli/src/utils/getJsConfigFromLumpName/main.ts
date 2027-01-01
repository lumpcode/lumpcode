import * as path from 'node:path';

import type { Failure, Success } from '@lumpcode/core';
import { failure, pathExists } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import { assertValidLumpName } from '../isValidLumpName';
import { lumpDirPath } from '../lumpDirPath';
import { resolveImportable } from '../resolveImportable';
import { validateLumpJsConfigFields } from '../validateLumpJsConfigFields';

export const JSON_LUMP_CONFIG_REMOVED =
  'JSON lump configs were removed in 0.12.0: rewrite config.json as config.ts. See https://www.lumpcode.com/docs/reference/migrate-0-12';

export async function getJsConfigFromLumpName(input: {
  lumpName: string;
  localConfigFolderPath: string;
}): Promise<Success<LumpJsConfig> | Failure<string>> {
  const { lumpName, localConfigFolderPath } = input;
  const nameCheck = assertValidLumpName(lumpName);
  if (!nameCheck.ok) return failure(nameCheck.message);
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

  const configPath = tsConfigExists ? lumpConfigTsPath : lumpConfigJsPath;
  const jsConfigResolution = await resolveImportable<LumpJsConfig>(configPath, 'default');
  if (!jsConfigResolution.success) return jsConfigResolution;

  return validateLumpJsConfigFields({ config: jsConfigResolution.data, lumpName, localConfigFolderPath });
}
