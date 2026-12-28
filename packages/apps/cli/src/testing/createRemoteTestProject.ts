import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { LocalConfig } from '../types/LocalConfig';
import { appendMissingGitignoreLines } from '../utils/appendMissingGitignoreLines';
import { createTempTestDirs } from '../utils/createTempTestDirs';
import { initBareRemoteAndCheckout } from '../utils/initBareRemoteAndCheckout';
import { LOCAL_CONFIG_FILE_NAME } from '../utils/readLocalConfig';
import { writeJsonFile } from '../utils/writeJsonFile';
import { writeProjectJson } from './multiBranchFixtures';

export type RemoteTestProject = {
  projectRoot: string;
  remoteDir: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  projectName: string;
};

/**
 * Temp project under `os.tmpdir()` with a bare `origin` (empty initial commit pushed to `main`)
 * and uncommitted `.lumpcode/project.json`. Pass `local` to also write `local.json`. Remove the
 * project with `removeTempTestDirs(project)`.
 */
export async function createRemoteTestProject(input: {
  /** mkdtemp prefix, trailing `-` included. */
  prefix: string;
  projectName: string;
  /** Written as `.lumpcode/local.json` when set. */
  local?: Partial<LocalConfig> & Pick<LocalConfig, 'mode'>;
  /** Also create `.lumpcode/lumps/`. Default false. */
  lumpsDir?: boolean;
  /** Append `.lumpcode/local.json` to `.gitignore` (what writeLocalJson does). Default false. */
  ignoreLocalJson?: boolean;
}): Promise<RemoteTestProject> {
  const { prefix, projectName, local, lumpsDir = false, ignoreLocalJson = false } = input;
  const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = await createTempTestDirs({ prefix });
  initBareRemoteAndCheckout({ projectRoot, remoteDir });
  if (ignoreLocalJson) await appendMissingGitignoreLines({ projectRoot, lines: ['.lumpcode/local.json'], into: 'gitignore' });
  if (lumpsDir) await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
  await writeProjectJson(localConfigFolderPath, { projectName });
  if (local) await writeJsonFile({ filePath: path.join(localConfigFolderPath, LOCAL_CONFIG_FILE_NAME), data: local });
  return { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath, projectName };
}
