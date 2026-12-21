import * as path from 'node:path';

import { execAsync, pathExists, success } from '@lumpcode/core';
import * as z from 'zod';

import { globalConfigFolderPath } from '../../constants';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import type { Mode } from '../../types/Mode';
import { commandFailure } from '../../utils/commandFailure';
import { createCliLogger } from '../../utils/createCliLogger';
import { localConfigFolderPath } from '../../utils/localConfigFolderPath';
import { lumpDirPath } from '../../utils/lumpDirPath';
import { readJsonFile } from '../../utils/readJsonFile';
import { LOCAL_CONFIG_FILE_NAME, readLocalConfig } from '../../utils/readLocalConfig';
import { readProjectJson } from '../../utils/readProjectJson';
import { runIndependentLumpExecution, type RunIndependentLumpExecutionFn } from '../../utils/runIndependentLumpExecution';
import { scaffoldLumpcodeProject } from '../../utils/scaffoldLumpcodeProject';
import { maybeStartDedicatedWorker, planAndRun } from './firstRun';
import {
  findExistingLumpConfig,
  promptLocalConfig,
  promptModeAndDedicated,
  recordFromUnknown,
  resolveProjectRoot,
  runPreflight,
  writeMergedLocalJson,
} from './preflight';
import {
  createDefaultPrompter,
  GLOBAL_GROUP_NOTE,
  noteWorkerNextStep,
  type SetupPrompter,
} from './prompter';
import {
  chooseCommand,
  chooseConfigFormat,
  commitPush,
  promptLumpName,
  resolveMatchSuffix,
  toPosix,
  writeEditorTypes,
  writeJsTsStub,
} from './stubAndGit';

export type { SetupPrompter } from './prompter';
export { contextsStubSource } from './stubAndGit';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    projectPath: z.string().optional().describe('Path to the project root directory'),
  }),
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: { projectRoot: string; lumpName?: string; branchName?: string; startedWorker?: boolean };
};

export interface Injections {
  isInteractive?: () => boolean;
  prompter?: SetupPrompter;
  /** Dedicated mode's first run (unit tests inject a fake). */
  runIndependentLumpExecution?: RunIndependentLumpExecutionFn;
  /** Tests: the worker folder (default `~/.lumpcode`) and the script the supervisor launch runs (the unit suite has no CLI bundle). */
  globalConfigFolderPath?: string;
  entryScript?: string;
}

const SKILL_INSTALL_COMMAND = 'npx skills add lumpcode/skills -y';
const SKILL_INSTALL_TIMEOUT_MS = 60_000;

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections = {}) => async (input) => {
  const isInteractive = injections.isInteractive ?? (() => process.stdin.isTTY === true);
  const prompter = injections.prompter ?? createDefaultPrompter();

  if (input.options.json) {
    return commandFailure('setup is interactive and does not support --json. Use project-setup for non-interactive init.');
  }
  if (!isInteractive()) {
    return commandFailure(
      'setup requires an interactive terminal. Use lumpcode project-setup for non-interactive init.',
    );
  }

  const messages: string[] = [];
  const logger = createCliLogger({ verbose: !!input.options.verbose });
  let printedLive = false;
  const note = (line: string) => {
    messages.push(line);
    console.log(line);
    printedLive = true;
  };

  const resolvedRoot = await resolveProjectRoot(input.options.projectPath);
  if (!resolvedRoot.success) return commandFailure(resolvedRoot.data);
  const projectRoot = resolvedRoot.data;

  const lumpcodeDir = localConfigFolderPath({ projectRoot });
  const lumpcodeExists = await pathExists(lumpcodeDir);

  let mode: Mode;
  let lumpName!: string;
  let relConfigPath!: string;
  let skipStub = false;
  let existingLocalMode: Mode | undefined;
  let existingLump: Awaited<ReturnType<typeof findExistingLumpConfig>> = undefined;

  if (lumpcodeExists) {
    const projectResult = await readProjectJson({ localConfigFolderPath: lumpcodeDir });
    if (!projectResult.success) return commandFailure(projectResult.data);
    existingLump = await findExistingLumpConfig(lumpcodeDir);
    const localResult = await readLocalConfig({ localConfigFolderPath: lumpcodeDir });
    if (localResult.success && existingLump) {
      messages.push('Already set up: .lumpcode/local.json and a lump are present. Nothing to do.');
      return success({ messages, data: { projectRoot, lumpName: existingLump.lumpName } });
    }
    if (localResult.success) existingLocalMode = localResult.data.mode;
  }

  const preflight = await runPreflight(projectRoot);
  if (!preflight.success) return commandFailure(preflight.data);
  const agentsOnPath = preflight.data;

  const installSkill = await prompter.confirm({
    message: 'Install the Lumpcode agent skill (npx skills add lumpcode/skills)?',
    defaultValue: true,
  });
  if (installSkill) {
    const skillResult = await execAsync(SKILL_INSTALL_COMMAND, {
      cwd: projectRoot,
      timeoutMillis: SKILL_INSTALL_TIMEOUT_MS,
    });
    if (!skillResult.success) {
      const warn = `Skill install failed; you can run \`npx skills add lumpcode/skills -y\` later. ${skillResult.data.message}`;
      messages.push(warn);
      logger.warn(warn);
    }
  }

  if (lumpcodeExists) {
    if (existingLocalMode) {
      mode = existingLocalMode;
    } else {
      const existingLocalRead = await readJsonFile<unknown>({
        filePath: path.join(lumpcodeDir, LOCAL_CONFIG_FILE_NAME),
        ifMissing: 'undefined',
      });
      if (!existingLocalRead.success) return commandFailure(existingLocalRead.data);
      const existingLocal = recordFromUnknown(existingLocalRead.data);
      const currentMode =
        existingLocal.mode === 'shared' || existingLocal.mode === 'dedicated'
          ? existingLocal.mode
          : undefined;

      const machine = await promptModeAndDedicated({ prompter, currentMode });
      if (!machine.success) return commandFailure(machine.data);
      mode = machine.data.mode;

      const writeLocal = await writeMergedLocalJson({
        lumpcodeDir,
        existing: existingLocal,
        ...machine.data,
      });
      if (!writeLocal.success) return commandFailure(writeLocal.data);
    }

    if (existingLump) {
      skipStub = true;
      lumpName = existingLump.lumpName;
      relConfigPath = toPosix(path.relative(projectRoot, existingLump.configPath));
    }
  } else {
    const localConfigResult = await promptLocalConfig({ projectRoot, prompter });
    if (!localConfigResult.success) return commandFailure(localConfigResult.data);
    const { primaryBranch, projectName } = localConfigResult.data;
    mode = localConfigResult.data.mode;

    const scaffoldResult = await scaffoldLumpcodeProject({
      projectRoot,
      project: { projectName, primaryBranch },
      local: { mode },
    });
    if (!scaffoldResult.success) return commandFailure(scaffoldResult.data);
    note(GLOBAL_GROUP_NOTE);
  }

  if (!skipStub) {
    const commandPaths = { localConfigFolderPath: lumpcodeDir, globalConfigFolderPath: injections.globalConfigFolderPath ?? globalConfigFolderPath };
    const configFormat = await chooseConfigFormat(prompter);
    await writeEditorTypes({ projectRoot, logger, messages });

    const commandTag = await chooseCommand({ agentsOnPath, prompter, commandPaths, note });
    if (!commandTag.success) return commandFailure(commandTag.data);

    const lumpNameResult = await promptLumpName({ lumpcodeDir, prompter });
    if (!lumpNameResult.success) return commandFailure(lumpNameResult.data);
    lumpName = lumpNameResult.data;

    const lumpDir = lumpDirPath({ localConfigFolderPath: lumpcodeDir, lumpName });
    const suffix = await resolveMatchSuffix({ projectRoot, prompter, format: configFormat });
    const configPath = path.join(lumpDir, `config.${configFormat}`);
    const writeResult = await writeJsTsStub({
      configPath,
      format: configFormat,
      suffix,
      commandTag: commandTag.data,
    });
    if (!writeResult.success) return commandFailure(writeResult.data);

    relConfigPath = toPosix(path.relative(projectRoot, configPath));
    note(`First lump config: ${relConfigPath}`);
  }

  if (skipStub) {
    noteWorkerNextStep(note);
    const startResult = await maybeStartDedicatedWorker({
      mode,
      projectRoot,
      lumpcodeDir,
      prompter,
      note,
      logger,
      verbose: !!input.options.verbose,
      globalConfigFolderPath: injections.globalConfigFolderPath ?? globalConfigFolderPath,
      ...(injections.entryScript ? { entryScript: injections.entryScript } : {}),
    });
    if (!startResult.success) return startResult;
    return success({ messages, data: { projectRoot, lumpName, ...startResult.data }, printed: printedLive });
  }

  await prompter.pause({ message: 'Edit the lump config if you want, then press Enter' });

  const commitResult = await commitPush({ projectRoot, lumpName, prompter, note });
  if (!commitResult.success) return commandFailure(commitResult.data);

  const runResult = await planAndRun({
    projectRoot,
    lumpcodeDir,
    lumpName,
    mode,
    relConfigPath,
    prompter,
    note,
    logger,
    runIndependent: injections.runIndependentLumpExecution ?? runIndependentLumpExecution,
  });
  if (!runResult.success) return runResult;

  const startResult = await maybeStartDedicatedWorker({
    mode,
    projectRoot,
    lumpcodeDir,
    prompter,
    note,
    logger,
    verbose: !!input.options.verbose,
    globalConfigFolderPath: injections.globalConfigFolderPath ?? globalConfigFolderPath,
    ...(injections.entryScript ? { entryScript: injections.entryScript } : {}),
  });
  if (!startResult.success) return startResult;
  return success({ messages, data: { ...runResult.data, ...startResult.data }, printed: printedLive });
};

export const command = {
  handlerMaker,
  name: 'setup',
  description: 'Interactive first-run drive: scaffold or resume holes; no-op when local.json and a lump exist',
  inputSchema,
} satisfies Command;
