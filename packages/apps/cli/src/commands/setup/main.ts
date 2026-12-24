import * as path from 'node:path';

import { type Failure, pathExists, type Success, success } from '@lumpcode/core';
import * as z from 'zod';

import { globalConfigFolderPath } from '../../constants';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure } from '../../utils/commandFailure';
import { createCliLogger } from '../../utils/createCliLogger';
import { localConfigFolderPath } from '../../utils/localConfigFolderPath';
import { lumpDirPath } from '../../utils/lumpDirPath';
import { runIndependentLumpExecution, type RunIndependentLumpExecutionFn } from '../../utils/runIndependentLumpExecution';
import { maybeStartDedicatedWorker, planAndRun } from './firstRun';
import { resolveProjectRoot, runPreflight } from './preflight';
import {
  type ExistingSetup,
  offerSkillInstall,
  readExistingSetup,
  resolveExistingProjectMode,
  scaffoldNewProject,
} from './projectState';
import { createDefaultPrompter, noteWorkerNextStep, type SetupPrompter } from './prompter';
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

/** Prompts for the first lump (format, command, name, match suffix) and writes its config stub. */
async function writeFirstLumpConfig(input: {
  projectRoot: string;
  lumpcodeDir: string;
  agentsOnPath: string[];
  prompter: SetupPrompter;
  globalConfigFolderPath: string;
  messages: string[];
  note: (line: string) => void;
  logger: ReturnType<typeof createCliLogger>;
}): Promise<Success<{ lumpName: string; relConfigPath: string }> | Failure<string>> {
  const { projectRoot, lumpcodeDir, prompter, note } = input;
  const commandPaths = { localConfigFolderPath: lumpcodeDir, globalConfigFolderPath: input.globalConfigFolderPath };
  const configFormat = await chooseConfigFormat(prompter);
  await writeEditorTypes({ projectRoot, logger: input.logger, messages: input.messages });

  const commandTag = await chooseCommand({ agentsOnPath: input.agentsOnPath, prompter, commandPaths, note });
  if (!commandTag.success) return commandTag;

  const lumpName = await promptLumpName({ lumpcodeDir, prompter });
  if (!lumpName.success) return lumpName;

  const lumpDir = lumpDirPath({ localConfigFolderPath: lumpcodeDir, lumpName: lumpName.data });
  const suffix = await resolveMatchSuffix({ projectRoot, prompter, format: configFormat });
  const configPath = path.join(lumpDir, `config.${configFormat}`);
  const writeResult = await writeJsTsStub({ configPath, format: configFormat, suffix, commandTag: commandTag.data });
  if (!writeResult.success) return writeResult;

  const relConfigPath = toPosix(path.relative(projectRoot, configPath));
  note(`First lump config: ${relConfigPath}`);
  return success({ lumpName: lumpName.data, relConfigPath });
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections = {}) => async (input) => {
  const isInteractive = injections.isInteractive ?? (() => process.stdin.isTTY === true);
  const prompter = injections.prompter ?? createDefaultPrompter();
  const workerFolderPath = injections.globalConfigFolderPath ?? globalConfigFolderPath;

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

  const existing = lumpcodeExists ? await readExistingSetup(lumpcodeDir) : success<ExistingSetup>({ hasValidLocalJson: false });
  if (!existing.success) return commandFailure(existing.data);
  const { existingLump, existingLocalMode, hasValidLocalJson } = existing.data;
  if (existingLump && hasValidLocalJson) {
    messages.push('Already set up: .lumpcode/local.json and a lump are present. Nothing to do.');
    return success({ messages, data: { projectRoot, lumpName: existingLump.lumpName } });
  }

  const preflight = await runPreflight(projectRoot);
  if (!preflight.success) return commandFailure(preflight.data);

  await offerSkillInstall({ projectRoot, prompter, messages, logger });

  const modeResult = lumpcodeExists
    ? await resolveExistingProjectMode({ lumpcodeDir, prompter, existingLocalMode })
    : await scaffoldNewProject({ projectRoot, prompter, note });
  if (!modeResult.success) return commandFailure(modeResult.data);
  const mode = modeResult.data;

  const startDedicatedWorker = () =>
    maybeStartDedicatedWorker({
      mode,
      projectRoot,
      lumpcodeDir,
      prompter,
      note,
      logger,
      verbose: !!input.options.verbose,
      globalConfigFolderPath: workerFolderPath,
      ...(injections.entryScript ? { entryScript: injections.entryScript } : {}),
    });

  if (existingLump) {
    noteWorkerNextStep(note);
    const startResult = await startDedicatedWorker();
    if (!startResult.success) return startResult;
    return success({ messages, data: { projectRoot, lumpName: existingLump.lumpName, ...startResult.data }, printed: printedLive });
  }

  const stub = await writeFirstLumpConfig({
    projectRoot,
    lumpcodeDir,
    agentsOnPath: preflight.data,
    prompter,
    globalConfigFolderPath: workerFolderPath,
    messages,
    note,
    logger,
  });
  if (!stub.success) return commandFailure(stub.data);
  const { lumpName, relConfigPath } = stub.data;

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

  const startResult = await startDedicatedWorker();
  if (!startResult.success) return startResult;
  return success({ messages, data: { ...runResult.data, ...startResult.data }, printed: printedLive });
};

export const command = {
  handlerMaker,
  name: 'setup',
  description: 'Interactive first-run drive: scaffold or resume holes; no-op when local.json and a lump exist',
  inputSchema,
} satisfies Command;
