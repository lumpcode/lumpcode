import * as path from 'node:path';

import { execAsync, type Failure, type Success, success } from '@lumpcode/core';

import type { Mode } from '../../types/Mode';
import type { createCliLogger } from '../../utils/createCliLogger';
import { readJsonFile } from '../../utils/readJsonFile';
import { LOCAL_CONFIG_FILE_NAME, readLocalConfig } from '../../utils/readLocalConfig';
import { readProjectJson } from '../../utils/readProjectJson';
import { scaffoldLumpcodeProject } from '../../utils/scaffoldLumpcodeProject';
import { findExistingLumpConfig, promptLocalConfig, promptModeAndDedicated, recordFromUnknown, writeMergedLocalJson } from './preflight';
import { GLOBAL_GROUP_NOTE, type SetupPrompter } from './prompter';

const SKILL_INSTALL_COMMAND = 'npx skills add lumpcode/skills -y';
const SKILL_INSTALL_TIMEOUT_MS = 60_000;

export type ExistingSetup = {
  /** The first lump with a `config.js` / `config.ts`, if any. */
  existingLump?: { lumpName: string; configPath: string };
  /** The mode of a valid `local.json`, if there is one. */
  existingLocalMode?: Mode;
  /** `local.json` exists and validates. */
  hasValidLocalJson: boolean;
};

/** What an existing `.lumpcode/` already holds. Fails only when `project.json` is unreadable. */
export async function readExistingSetup(lumpcodeDir: string): Promise<Success<ExistingSetup> | Failure<string>> {
  const projectResult = await readProjectJson({ localConfigFolderPath: lumpcodeDir });
  if (!projectResult.success) return projectResult;
  const existingLump = await findExistingLumpConfig(lumpcodeDir);
  const localResult = await readLocalConfig({ localConfigFolderPath: lumpcodeDir });
  return success({
    ...(existingLump ? { existingLump } : {}),
    ...(localResult.success ? { existingLocalMode: localResult.data.mode } : {}),
    hasValidLocalJson: localResult.success,
  });
}

/** Asks to install the agent skill; a failed install is a warning, never a setup failure. */
export async function offerSkillInstall(input: {
  projectRoot: string;
  prompter: SetupPrompter;
  messages: string[];
  logger: ReturnType<typeof createCliLogger>;
}): Promise<void> {
  const installSkill = await input.prompter.confirm({
    message: 'Install the Lumpcode agent skill (npx skills add lumpcode/skills)?',
    defaultValue: true,
  });
  if (!installSkill) return;
  const skillResult = await execAsync(SKILL_INSTALL_COMMAND, {
    cwd: input.projectRoot,
    timeoutMillis: SKILL_INSTALL_TIMEOUT_MS,
  });
  if (skillResult.success) return;
  const warn = `Skill install failed; you can run \`${SKILL_INSTALL_COMMAND}\` later. ${skillResult.data.message}`;
  input.messages.push(warn);
  input.logger.warn(warn);
}

/**
 * The mode of an existing `.lumpcode/`: a valid `local.json` keeps its mode; otherwise the
 * operator picks one (the current raw `mode` first) and it is merged into `local.json`.
 */
export async function resolveExistingProjectMode(input: {
  lumpcodeDir: string;
  prompter: SetupPrompter;
  existingLocalMode: Mode | undefined;
}): Promise<Success<Mode> | Failure<string>> {
  if (input.existingLocalMode) return success(input.existingLocalMode);
  const existingLocalRead = await readJsonFile<unknown>({
    filePath: path.join(input.lumpcodeDir, LOCAL_CONFIG_FILE_NAME),
    ifMissing: 'undefined',
  });
  if (!existingLocalRead.success) return existingLocalRead;
  const existingLocal = recordFromUnknown(existingLocalRead.data);
  const currentMode = existingLocal.mode === 'shared' || existingLocal.mode === 'dedicated' ? existingLocal.mode : undefined;

  const machine = await promptModeAndDedicated({ prompter: input.prompter, currentMode });
  if (!machine.success) return machine;

  const writeLocal = await writeMergedLocalJson({ lumpcodeDir: input.lumpcodeDir, existing: existingLocal, ...machine.data });
  if (!writeLocal.success) return writeLocal;
  return success(machine.data.mode);
}

/** Prompts for `project.json` and `local.json`, scaffolds `.lumpcode/`, and returns the chosen mode. */
export async function scaffoldNewProject(input: {
  projectRoot: string;
  prompter: SetupPrompter;
  note: (line: string) => void;
}): Promise<Success<Mode> | Failure<string>> {
  const localConfigResult = await promptLocalConfig({ projectRoot: input.projectRoot, prompter: input.prompter });
  if (!localConfigResult.success) return localConfigResult;
  const { primaryBranch, projectName, mode } = localConfigResult.data;

  const scaffoldResult = await scaffoldLumpcodeProject({
    projectRoot: input.projectRoot,
    project: { projectName, primaryBranch },
    local: { mode },
  });
  if (!scaffoldResult.success) return scaffoldResult;
  input.note(GLOBAL_GROUP_NOTE);
  return success(mode);
}
