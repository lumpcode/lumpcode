import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import {
  execAsync,
  type Failure,
  failure,
  nodeErrnoCode,
  pathExists,
  type Success,
  success,
} from '@lumpcode/core';

import { DISCOVERY_GIT_TIMEOUT_MS } from '../../consts';
import type { Mode } from '../../types/Mode';
import { discoverLumpNames } from '../../utils/discoverLoadableLumpNames';
import { isValidProjectName, resolveInferredProjectName } from '../../utils/getProjectName';
import { listRemoteHeadBranches } from '../../utils/listRemoteHeadBranches';
import { lumpDirPath } from '../../utils/lumpDirPath';
import { LOCAL_CONFIG_FILE_NAME } from '../../utils/readLocalConfig';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { AGENT_PRESETS, CONFIG_FILE_NAMES, type SetupPrompter } from './prompter';

export async function resolveProjectRoot(
  projectPathOpt: string | undefined,
): Promise<Success<string> | Failure<string>> {
  const startDir = path.resolve(process.cwd(), projectPathOpt?.trim() ? projectPathOpt.trim() : '.');
  try {
    const stat = await fs.stat(startDir);
    if (!stat.isDirectory()) {
      return failure(`Project path is not a directory: ${startDir}`);
    }
  } catch (error: unknown) {
    if (nodeErrnoCode(error) === 'ENOENT') {
      return failure(`Project path does not exist: ${startDir}`);
    }
    return failure(`Cannot read project path ${startDir}: ${String(error)}`);
  }
  const top = await execAsync('git rev-parse --show-toplevel', { cwd: startDir });
  if (!top.success || top.data.stdout.trim() === '') {
    return failure(`Not a git repository (expected a working tree at ${startDir})`);
  }
  const gitRoot = top.data.stdout.trim();
  try {
    if ((await fs.realpath(startDir)) === (await fs.realpath(gitRoot))) {
      return success(startDir);
    }
  } catch {
    return success(gitRoot);
  }
  return success(gitRoot);
}

export async function runPreflight(projectRoot: string): Promise<Success<string[]> | Failure<string>> {
  const origin = await execAsync('git remote get-url origin', { cwd: projectRoot });
  if (!origin.success || origin.data.stdout.trim() === '') {
    return failure('No git remote named origin. Add origin, then re-run setup.');
  }
  const reachable = await execAsync('git ls-remote --heads origin', {
    cwd: projectRoot,
    timeoutMillis: DISCOVERY_GIT_TIMEOUT_MS,
  });
  if (!reachable.success) {
    return failure(`origin is not reachable: ${reachable.data.message}`);
  }
  const userName = await execAsync('git config user.name', { cwd: projectRoot });
  const userEmail = await execAsync('git config user.email', { cwd: projectRoot });
  if (!userName.success || !userName.data.stdout.trim() || !userEmail.success || !userEmail.data.stdout.trim()) {
    return failure('git user.name and user.email must be set for setup to commit.');
  }
  return success(detectAgentsOnPath());
}

function detectAgentsOnPath(): string[] {
  return AGENT_PRESETS.filter((agent) => binaryOnPath(agent.bin)).map((agent) => agent.tag);
}

function binaryOnPath(bin: string): boolean {
  const pathEnv = process.env.PATH ?? '';
  const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (existsSync(path.join(dir, bin + ext))) return true;
    }
  }
  return false;
}

export async function promptLocalConfig(input: {
  projectRoot: string;
  prompter: SetupPrompter;
}): Promise<
  | Success<{
    projectName: string;
    primaryBranch: string;
    mode: Mode;
  }>
  | Failure<string>
> {
  const { projectRoot, prompter } = input;
  const inferredName = await resolveInferredProjectName({ projectRoot });
  if (!inferredName.success) return inferredName;
  let projectName = inferredName.data;
  const useName = await prompter.confirm({
    message: `Use project name "${projectName}"?`,
    defaultValue: true,
  });
  if (!useName) {
    while (true) {
      const typed = (await prompter.input({ message: 'Project name' })).trim();
      if (isValidProjectName(typed)) {
        projectName = typed;
        break;
      }
    }
  }

  let primaryBranch = await inferPrimaryBranch(projectRoot);
  if (primaryBranch) {
    const useBranch = await prompter.confirm({
      message: `Use primary branch "${primaryBranch}"?`,
      defaultValue: true,
    });
    if (!useBranch) {
      const typed = (await prompter.input({ message: 'Primary branch', defaultValue: primaryBranch })).trim();
      if (typed) primaryBranch = typed;
    }
  } else {
    primaryBranch = (await prompter.input({ message: 'Primary branch' })).trim();
    if (!primaryBranch) {
      return failure('A primary branch is required.');
    }
  }
  const onOrigin = await remoteHasBranch(projectRoot, primaryBranch);
  if (!onOrigin) {
    return failure(`Branch "${primaryBranch}" is not on origin. Create it on the remote, then re-run setup.`);
  }

  const machine = await promptModeAndDedicated({ prompter });
  if (!machine.success) return machine;

  return success({ projectName, primaryBranch, ...machine.data });
}

export async function promptModeAndDedicated(input: {
  prompter: SetupPrompter;
  currentMode?: Mode;
}): Promise<Success<{ mode: Mode }> | Failure<string>> {
  const { prompter, currentMode } = input;
  const sharedChoice = { value: 'shared', label: 'shared (rehearse on this branch)' };
  const dedicatedChoice = { value: 'dedicated', label: 'dedicated (a worker owns this checkout)' };
  const mode = (await prompter.select({
    message: 'Which mode should this machine use?',
    choices: currentMode === 'dedicated' ? [dedicatedChoice, sharedChoice] : [sharedChoice, dedicatedChoice],
  })) as Mode;

  if (mode === 'dedicated') {
    const wipeOk = await prompter.confirm({
      message: 'Dedicated mode: a worker owns this checkout and discards any change in it. Continue?',
      defaultValue: true,
    });
    if (!wipeOk) {
      return failure('A dedicated checkout belongs to the worker. Aborting setup.');
    }
  }

  return success({ mode });
}

async function inferPrimaryBranch(projectRoot: string): Promise<string> {
  const originHead = await execAsync('git rev-parse --abbrev-ref origin/HEAD', { cwd: projectRoot });
  if (originHead.success) {
    const ref = originHead.data.stdout.trim();
    if (ref.startsWith('origin/') && ref !== 'origin/HEAD') {
      return ref.slice('origin/'.length);
    }
  }
  const current = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: projectRoot });
  if (current.success) {
    const branch = current.data.stdout.trim();
    if (branch && branch !== 'HEAD') return branch;
  }
  return '';
}

async function remoteHasBranch(projectRoot: string, branch: string): Promise<boolean> {
  const listed = await listRemoteHeadBranches({
    cwd: projectRoot,
    branchGlob: branch,
    timeoutMillis: DISCOVERY_GIT_TIMEOUT_MS,
  });
  return listed.success && listed.data.includes(branch);
}

export function recordFromUnknown(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

export async function writeMergedLocalJson(input: {
  lumpcodeDir: string;
  existing: Record<string, unknown>;
  mode: Mode;
}): Promise<Success<void> | Failure<string>> {
  const { workspaceStrategy: _removedWorkspaceStrategy, ...kept } = input.existing;
  const data: Record<string, unknown> = { ...kept, mode: input.mode };
  if (input.mode === 'shared') delete data.maxParallelRun;
  return writeJsonFile({
    filePath: path.join(input.lumpcodeDir, LOCAL_CONFIG_FILE_NAME),
    data,
    pretty: true,
    trailingNewline: true,
  });
}

export async function findExistingLumpConfig(
  lumpcodeDir: string,
): Promise<{ lumpName: string; configPath: string } | undefined> {
  for (const lumpName of await discoverLumpNames(lumpcodeDir)) {
    const lumpDir = lumpDirPath({ localConfigFolderPath: lumpcodeDir, lumpName });
    for (const name of CONFIG_FILE_NAMES) {
      const configPath = path.join(lumpDir, name);
      if (await pathExists(configPath)) return { lumpName, configPath };
    }
  }
  return undefined;
}
