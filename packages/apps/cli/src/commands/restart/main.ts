import { failure, success } from '@lumpcode/core';
import * as z from 'zod';

import { WORKER_PROCESS_EXIT_WAIT_MS } from '../../consts';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import {
  assertDedicatedWorkerRequired,
  commandFailure,
  createCliLogger,
  getValidatedProjectName,
  listLiveWorkerProcessLockHolders,
  readProjectLocalConfig,
  readWorkerState,
  startWorker,
  type StartWorkerOutput,
  stopWorkerProcesses,
  workerLogFilePath,
} from '../../utils';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    maxParallelRun: z
      .number()
      .optional()
      .describe('Override local.json maxParallelRun (default: the value the last start stored)'),
  }),
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: {
    projectName: string;
    status: StartWorkerOutput['status'];
    /** The new supervisor's pid. */
    pid: number;
  };
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  /** Tests: the script the supervisor launch runs, the wait after SIGTERM, the lock wait. */
  entryScript?: string;
  processExitWaitMs?: number;
  lockWaitMs?: number;
}

/**
 * Restarts the worker's long-lived processes, each new one after the old one exited, so a new
 * CLI version takes over: SIGTERM the supervisor and wait for it (it stops its orchestrator),
 * SIGTERM an orchestrator still alive, each wait bounded then SIGKILL, then `startWorker` with
 * the stored `maxParallelRun` and `verbose` unless given new ones. Running executors go on.
 */
const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const waitMs = injections.processExitWaitMs ?? WORKER_PROCESS_EXIT_WAIT_MS;
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: input.options.json === true, prefix: '[lumpcode restart]' });

  const nameResult = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
  if (!nameResult.success) return commandFailure(nameResult.data);
  const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
  if (!localConfigResult.success) return failure({ messages: [localConfigResult.data] });
  const dedicatedRequired = assertDedicatedWorkerRequired({ mode: localConfigResult.data.mode, command: 'restart' });
  if (!dedicatedRequired.success) {
    return failure({ messages: [dedicatedRequired.data.message], data: { code: dedicatedRequired.data.code } });
  }
  const cliMaxParallelRun = input.options.maxParallelRun;
  if (cliMaxParallelRun !== undefined && (!Number.isInteger(cliMaxParallelRun) || cliMaxParallelRun < 1)) {
    return failure({ messages: ['--maxParallelRun must be a positive integer.'] });
  }
  const projectName = nameResult.data;
  const worker = { globalConfigFolderPath, projectName };

  const stored = await readWorkerState(worker);
  const state = stored.success ? stored.data : undefined;
  if (!stored.success) logger.warn(`${stored.data}: starting without the stored options`);

  const messages: string[] = [];
  const stoppedPids: number[] = [];
  const supervisors = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
  if (supervisors.length > 0) {
    await stopWorkerProcesses({ owners: supervisors, waitMs, logger, label: 'worker' });
    stoppedPids.push(...supervisors.map((holder) => holder.pid));
  }
  const orchestrators = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
  if (orchestrators.length > 0) {
    await stopWorkerProcesses({ owners: orchestrators, waitMs, logger, label: 'worker' });
    stoppedPids.push(...orchestrators.map((holder) => holder.pid));
  }
  if (stoppedPids.length > 0) {
    messages.push(`Stopped the previous worker (pid ${stoppedPids.join(', ')}).`);
  }

  const maxParallelRun = cliMaxParallelRun ?? state?.maxParallelRun;
  const verbose = input.options.verbose === true || state?.verbose === true;
  const started = await startWorker({
    projectRoot,
    globalConfigFolderPath,
    projectName,
    logger,
    ...(maxParallelRun !== undefined ? { maxParallelRun } : {}),
    ...(verbose ? { verbose: true } : {}),
    ...(injections.entryScript ? { entryScript: injections.entryScript } : {}),
    ...(injections.lockWaitMs !== undefined ? { lockWaitMs: injections.lockWaitMs } : {}),
  });
  if (!started.success) return commandFailure(started.data);
  const { status, pid } = started.data;
  messages.push(
    status === 'started'
      ? `The worker of "${projectName}" started (pid ${pid}). Follow it with \`lumpcode worker-status\` and \`lumpcode worker-log\` (${workerLogFilePath(worker)}).`
      : `The worker of "${projectName}" is already running (pid ${pid}).`,
  );
  return success({ messages, data: { projectName, status, pid } });
};

export const command = {
  handlerMaker,
  name: 'restart',
  description:
    'Restart the project\'s worker so a new CLI version or a local.json edit applies; active runs go on. Keeps the stored --maxParallelRun unless given a new one.',
  inputSchema,
} satisfies Command;
