import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { workerDirPath } from '../utils/workerPaths';

/** `~/.lumpcode/workers/<project>/followups/`, spelled out so tests do not depend on the code under test. */
export function followupsDirForTest(input: { globalConfigFolderPath: string; projectName: string }): string {
  return path.join(workerDirPath(input), 'followups');
}

/**
 * Writes `followups/<id>.json` with the fields `followupWorktree` reads (`id`, `workBranch`,
 * `workspacePath`) plus a dead host owner, as a handed-over run leaves it. Returns its path.
 */
export async function writeFollowupRecord(input: {
  globalConfigFolderPath: string;
  projectName: string;
  id: string;
  workBranch: string;
  workspacePath: string;
  pushed?: boolean;
  lumpName?: string;
}): Promise<string> {
  const dir = followupsDirForTest(input);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${input.id}.json`);
  const record = {
    version: 1,
    id: input.id,
    lumpName: input.lumpName ?? 'l',
    discoveryBranch: 'main',
    baseBranch: 'main',
    workBranch: input.workBranch,
    pushed: input.pushed ?? true,
    workspacePath: input.workspacePath,
    lumpVariables: {},
    contexts: [],
    startedAt: new Date().toISOString(),
    owner: { pid: 999_999, startId: 'dead' },
  };
  await fs.writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return filePath;
}

/** Removes `followups/<id>.json`, as followup close does last. */
export async function removeFollowupRecord(input: { globalConfigFolderPath: string; projectName: string; id: string }): Promise<void> {
  await fs.rm(path.join(followupsDirForTest(input), `${input.id}.json`), { force: true });
}
