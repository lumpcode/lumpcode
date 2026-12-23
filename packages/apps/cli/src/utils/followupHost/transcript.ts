import type { Logger } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { FollowupRecord } from '../followupRegistry';
import { prepareLumpTranscriptFile } from '../lumpTranscriptFilePath';

/**
 * Opens the run's `<lumpExecutionId>.log` for appending and writes the start line of this launch.
 * Undefined with `writeTranscripts: false` or when the file cannot be prepared (warned).
 */
export async function openFollowupTranscript(input: {
  projectRoot: string;
  record: FollowupRecord;
  jsConfig: LumpJsConfig;
  logger: Logger;
}): Promise<((chunk: string) => void) | undefined> {
  const { record, logger } = input;
  if (input.jsConfig.writeTranscripts === false) return undefined;
  const prepared = await prepareLumpTranscriptFile({
    projectRoot: input.projectRoot,
    lumpName: record.lumpName,
    discoveryBranch: record.discoveryBranch,
    lumpExecutionId: record.id,
  });
  if (!prepared.success) {
    logger.warn(`followup ${record.id}: transcript not written: ${prepared.data}`);
    return undefined;
  }
  try {
    prepared.data.write(`--- followup started (pid ${process.pid}) ---\n`);
  } catch (error) {
    logger.warn(`followup ${record.id}: transcript not written: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  return prepared.data.write;
}
