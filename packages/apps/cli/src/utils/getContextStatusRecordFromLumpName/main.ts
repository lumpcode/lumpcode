import type { Failure, Success } from '@lumpcode/core';

import type { ContextStatusRecord } from '../../types';
import { contextStatusRecordPath } from '../contextStatusRecordPath';
import { readJsonFile } from '../readJsonFile';

export async function getContextStatusRecordFromLumpName(input: {
  lumpName: string;
  projectRoot: string;
}): Promise<Success<ContextStatusRecord> | Failure<string>> {
  const { lumpName, projectRoot } = input;
  const csrPath = contextStatusRecordPath({ projectRoot, lumpName });
  const contextStatusRecordRes = await readJsonFile<ContextStatusRecord>({ filePath: csrPath });
  if (!contextStatusRecordRes.success) return contextStatusRecordRes;
  return contextStatusRecordRes;
}
