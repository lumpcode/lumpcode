import { execAsync, type Failure, type Success, success } from '@lumpcode/core';

import { globalConfigFolderPath } from '../../constants';
import type { CommandOutput } from '../../types';
import type { Mode } from '../../types/Mode';
import { commandFailure } from '../../utils/commandFailure';
import type { createCliLogger } from '../../utils/createCliLogger';
import { getProjectName } from '../../utils/getProjectName';
import { installRunAbortHandlers } from '../../utils/installRunAbortHandlers';
import { planLumpFromJsConfig } from '../../utils/planLumpFromJsConfig';
import type { RunIndependentLumpExecutionFn } from '../../utils/runIndependentLumpExecution';
import { runLumpFromJsConfigFailureMessage } from '../../utils/runLumpFromJsConfig';
import { runLumpFromLumpName } from '../../utils/runLumpFromLumpName';
import { startWorker } from '../../utils/startWorker';
import { workerLogFilePath } from '../../utils/workerPaths';
import { noteWorkerNextStep, type SetupPrompter } from './prompter';
import { commitPush } from './stubAndGit';

export async function planAndRun(input: {
  projectRoot: string;
  lumpcodeDir: string;
  lumpName: string;
  mode: Mode;
  relConfigPath: string;
  prompter: SetupPrompter;
  note: (line: string) => void;
  logger: ReturnType<typeof createCliLogger>;
  runIndependent: RunIndependentLumpExecutionFn;
}): Promise<Success<{ projectRoot: string; lumpName: string; branchName?: string }> | Failure<CommandOutput>> {
  while (true) {
    const plan = await planLumpFromJsConfig({
      lumpName: input.lumpName,
      localConfigFolderPath: input.lumpcodeDir,
      globalConfigFolderPath,
      projectRoot: input.projectRoot,
      depth: 'contexts',
    });
    if (!plan.success) return commandFailure(plan.data);
    const contexts = plan.data.contexts ?? [];
    if (contexts.length === 0) {
      input.note('Plan has no contexts. Edit the lump config and try again.');
      await input.prompter.pause({
        message: `Edit ${input.relConfigPath}, then press Enter`,
      });
      if (input.mode === 'dedicated') {
        const pushed = await commitPush({
          projectRoot: input.projectRoot,
          lumpName: input.lumpName,
          prompter: input.prompter,
          note: input.note,
          subject: `Edit ${input.lumpName}`,
        });
        if (!pushed.success) return commandFailure(pushed.data);
      }
      continue;
    }
    input.note(`Contexts: ${contexts.map((context) => context.name).join(', ')}`);
    const shouldRun = await input.prompter.confirm({
      message: 'Run the lump now? This invokes your coding agent (LLM cost).',
      defaultValue: true,
    });
    if (!shouldRun) {
      noteWorkerNextStep(input.note);
      return success({ projectRoot: input.projectRoot, lumpName: input.lumpName });
    }
    break;
  }

  const abortController = new AbortController();
  const disposeAbortHandlers = installRunAbortHandlers({ abortController, logger: input.logger });
  try {
    if (input.mode === 'dedicated') {
      const ran = await input.runIndependent({
        lumpName: input.lumpName,
        projectRoot: input.projectRoot,
        globalConfigFolderPath,
        logger: input.logger,
        signal: abortController.signal,
        liveStepWrite: (text) => {
          process.stdout.write(text);
        },
      });
      if (!ran.success) return commandFailure(ran.data);
      if (ran.data.kind !== 'executed') {
        input.note(ran.data.message);
        noteWorkerNextStep(input.note);
        return success({ projectRoot: input.projectRoot, lumpName: input.lumpName });
      }
      const { result } = ran.data;
      if (result.status !== 'pushed' && result.status !== 'nothingToDo') {
        return commandFailure(`First run ${result.status}${result.message ? `: ${result.message}` : ''}`);
      }
      const branchName = result.status === 'pushed' ? result.branch : undefined;
      if (branchName) input.note(`Pushed ${branchName}.`);
      noteWorkerNextStep(input.note);
      return success({ projectRoot: input.projectRoot, lumpName: input.lumpName, ...(branchName ? { branchName } : {}) });
    }
    const runLumpRes = await runLumpFromLumpName({
      lumpName: input.lumpName,
      localConfigFolderPath: input.lumpcodeDir,
      globalConfigFolderPath,
      sourceProjectRoot: input.projectRoot,
      logger: input.logger,
      signal: abortController.signal,
    });
    if (!runLumpRes.success) {
      return commandFailure(runLumpFromJsConfigFailureMessage(runLumpRes.data));
    }
    if (runLumpRes.data.skipped) {
      input.note(runLumpRes.data.reasonDetail ?? runLumpRes.data.reason);
      noteWorkerNextStep(input.note);
      return success({ projectRoot: input.projectRoot, lumpName: input.lumpName });
    }
    const head = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: input.projectRoot });
    const branchName = head.success ? head.data.stdout.trim() : undefined;
    if (branchName) input.note(`Ran on branch ${branchName}.`);
    noteWorkerNextStep(input.note);
    return success({ projectRoot: input.projectRoot, lumpName: input.lumpName, branchName });
  } finally {
    disposeAbortHandlers();
  }
}

export async function maybeStartDedicatedWorker(input: {
  mode: Mode;
  projectRoot: string;
  lumpcodeDir: string;
  prompter: SetupPrompter;
  note: (line: string) => void;
  logger: ReturnType<typeof createCliLogger>;
  verbose: boolean;
  globalConfigFolderPath: string;
  entryScript?: string;
}): Promise<Success<{ startedWorker?: boolean }> | Failure<CommandOutput>> {
  if (input.mode !== 'dedicated') return success({});
  const leaveWorker = await input.prompter.confirm({
    message: 'Leave a worker running?',
    defaultValue: true,
  });
  if (!leaveWorker) return success({});

  const nameResult = await getProjectName({
    localConfigFolderPath: input.lumpcodeDir,
    projectRoot: input.projectRoot,
  });
  if (!nameResult.success) return commandFailure(nameResult.data);

  const started = await startWorker({
    projectRoot: input.projectRoot,
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: nameResult.data,
    logger: input.logger,
    ...(input.verbose ? { verbose: true } : {}),
    ...(input.entryScript ? { entryScript: input.entryScript } : {}),
  });
  if (!started.success) return commandFailure(started.data);
  const logPath = workerLogFilePath({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: nameResult.data });
  input.note(
    `${started.data.status === 'started' ? 'Worker started' : 'Worker already running'} (pid ${started.data.pid}). Follow it with lumpcode worker-status and lumpcode worker-log (${logPath}); stop it with lumpcode stop.`,
  );
  return success({ startedWorker: true });
}
