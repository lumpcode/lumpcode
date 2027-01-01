import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { pathExists } from '@lumpcode/core';

import type { LocalConfig } from '../types/LocalConfig';
import type { ProjectJsonConfig } from '../types/ProjectJsonConfig';
import {
  appendMissingGitignoreLines,
  execGit,
  gitCommitAllAndPush,
  writeJsonFile,
} from '../utils';
import { LOCAL_CONFIG_FILE_NAME } from '../utils/readLocalConfig';
import { PROJECT_JSON_FILE_NAME } from '../utils/readProjectJson';
import { writeRunnableLumpConfigTs } from './runnableLumpConfigTs';

export async function writeLocalJson(
  localConfigFolderPath: string,
  config: Partial<LocalConfig> & Pick<LocalConfig, 'mode'>,
): Promise<void> {
  const projectRoot = path.dirname(localConfigFolderPath);
  await appendMissingGitignoreLines({ projectRoot, lines: ['.lumpcode/local.json'], into: 'gitignore' });

  await writeJsonFile({ filePath: path.join(localConfigFolderPath, LOCAL_CONFIG_FILE_NAME), data: config });
}

/** Writes `.lumpcode/project.json`. */
export async function writeProjectJson(
  localConfigFolderPath: string,
  config: Partial<ProjectJsonConfig> & Pick<ProjectJsonConfig, 'projectName'>,
): Promise<void> {
  await fs.mkdir(localConfigFolderPath, { recursive: true });
  await writeJsonFile({
    filePath: path.join(localConfigFolderPath, PROJECT_JSON_FILE_NAME),
    data: config,
  });
}

export async function writeMinimalLump(
  projectRoot: string,
  lumpName: string,
  configOverrides: Record<string, unknown> = {},
): Promise<void> {
  await writeRunnableLumpConfigTs({
    localConfigFolderPath: path.join(projectRoot, '.lumpcode'),
    lumpName,
    configOverrides,
  });
}

export function gitCurrentBranch(cwd: string): string {
  return execGit('rev-parse --abbrev-ref HEAD', cwd);
}

export async function createIntegrationBranch(input: { projectRoot: string; branchName: string }): Promise<void> {
  const { projectRoot, branchName } = input;

  const lumpcodeDir = path.join(projectRoot, '.lumpcode');
  const localJsonPath = path.join(lumpcodeDir, LOCAL_CONFIG_FILE_NAME);
  const projectJsonPath = path.join(lumpcodeDir, 'project.json');
  const savedLocalJson = await fs.readFile(localJsonPath, 'utf-8').catch(() => null);
  const savedProjectJson = await fs.readFile(projectJsonPath, 'utf-8').catch(() => null);

  await commitLumpcodeMetadataOnCurrentBranch(projectRoot);
  await commitMainLumpsIfPresent(projectRoot);

  execGit('fetch origin main', projectRoot);
  execGit(`checkout -b ${branchName} origin/main`, projectRoot);

  gitCommitAllAndPush({
    cwd: projectRoot,
    message: `integration branch ${branchName}`,
    branch: branchName,
    stageAll: false,
    setUpstream: true,
  });
  execGit('checkout main', projectRoot);

  await fs.mkdir(lumpcodeDir, { recursive: true });
  if (savedProjectJson !== null) {
    await fs.writeFile(projectJsonPath, savedProjectJson, 'utf-8');
  }
  if (savedLocalJson !== null) {
    await fs.writeFile(localJsonPath, savedLocalJson, 'utf-8');
  }
}

async function commitMainLumpsIfPresent(projectRoot: string): Promise<void> {
  const lumpsDir = path.join(projectRoot, '.lumpcode/lumps');
  if (!(await pathExists(lumpsDir))) {
    return;
  }
  execGit('add .lumpcode/lumps', projectRoot);
  const porcelain = execGit('status --porcelain .lumpcode/lumps', projectRoot);
  if (!porcelain) {
    return;
  }
  execGit('commit -m "lump configs"', projectRoot);
  const branch = gitCurrentBranch(projectRoot);
  try {
    execGit(`push origin ${branch}`, projectRoot);
  } catch {
    execGit('push -u origin HEAD', projectRoot);
  }
}

async function commitLumpcodeMetadataOnCurrentBranch(projectRoot: string): Promise<void> {
  const pathsToAdd: string[] = [];
  const gitignorePath = path.join(projectRoot, '.gitignore');
  const projectJsonPath = path.join(projectRoot, '.lumpcode', 'project.json');

  if (await pathExists(projectJsonPath)) {
    pathsToAdd.push('.lumpcode/project.json');
  }
  if (await pathExists(gitignorePath)) {
    pathsToAdd.push('.gitignore');
  }
  if (pathsToAdd.length === 0) return;

  execGit(`add ${pathsToAdd.join(' ')}`, projectRoot);
  const porcelain = execGit('status --porcelain', projectRoot);
  if (!porcelain) return;

  execGit('commit -m "lumpcode metadata"', projectRoot);
  const branch = gitCurrentBranch(projectRoot);
  try {
    execGit(`push origin ${branch}`, projectRoot);
  } catch {
    execGit('push -u origin HEAD', projectRoot);
  }
}
