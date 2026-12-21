import { success } from '@lumpcode/core';
import * as z from 'zod';

import { EXECUTOR_FORCE_STOP_WAIT_MS, WORKER_PROCESS_EXIT_WAIT_MS } from '../../consts';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import {
  CLI_VERSION,
  countWorkerRunningLumpExecutions,
  createCliLogger,
  getProjectName,
  legacyProcessLabel,
  listLiveWorkerProcessLockHolders,
  openExecutionQueue,
  readWorkerState,
  stopLegacyDaemonProcesses,
  stopWorkerProcesses,
  workerLogFilePath,
  writeWorkerState,
} from '../../utils';
import { commandFailure } from '../../utils/commandFailure';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    force: z
      .boolean()
      .optional()
      .describe('Also stop the worker\'s running executors (their agents are stopped, nothing is pushed) instead of draining'),
  }),
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: {
    projectName: string;
    status: 'draining' | 'stopped' | 'notRunning';
    executors?: number;
  };
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  /** Tests: the waits after SIGTERM (long-lived processes, `--force` executors, 0.11 processes). */
  processExitWaitMs?: number;
  executorForceStopWaitMs?: number;
  legacyWaitMs?: number;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const processExitWaitMs = injections.processExitWaitMs ?? WORKER_PROCESS_EXIT_WAIT_MS;
  const force = input.options.force === true;
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json, prefix: '[lumpcode stop]' });

  const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);
  const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
  if (!nameResult.success) return commandFailure(nameResult.data);
  const projectName = nameResult.data;
  const worker = { globalConfigFolderPath, projectName };
  const messages: string[] = [];

  const legacy = await stopLegacyDaemonProcesses({ ...worker, logger, ...(injections.legacyWaitMs !== undefined ? { waitMs: injections.legacyWaitMs } : {}) });
  for (const stopped of legacy) messages.push(`Stopped the ${legacyProcessLabel(stopped)}.`);

  const state = await readWorkerState(worker);
  const supervisors = await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });
  const orchestrators = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
  const stateData = state.success ? state.data : undefined;
  if (stateData?.desired === 'stopped' || stateData === undefined) {
    if (supervisors.length === 0 && orchestrators.length === 0 && !force) {
      return success({ messages: [...messages, `The worker of "${projectName}" is not running.`], data: { projectName, status: 'notRunning' as const } });
    }
  }

  await writeWorkerState({
    ...worker,
    state: stateData
      ? { ...stateData, desired: 'stopped' }
      : { version: 1, desired: 'stopped', projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION },
  });

  const executionQueue = openExecutionQueue(worker);
  if (force) {
    const owners = await listLiveWorkerExecutorOwners(executionQueue);
    if (owners.length > 0) {
      const { killed } = await stopWorkerProcesses({
        owners,
        waitMs: injections.executorForceStopWaitMs ?? EXECUTOR_FORCE_STOP_WAIT_MS,
        logger,
        label: 'executor',
      });
      messages.push(
        `Stopped ${owners.length} executor(s)${killed.length > 0 ? ` (${killed.length} killed after the wait: orphaned, the next start cleans them)` : ''}.`,
      );
    }
  } else {
    const { count } = await countWorkerRunningLumpExecutions(executionQueue);
    if (count > 0 && supervisors.length > 0) {
      return success({
        messages: [
          ...messages,
          `Draining: ${count} executor(s) running, the worker of "${projectName}" stops when they end; follow it with \`lumpcode worker-status\` (log: ${workerLogFilePath(worker)}).`,
        ],
        data: { projectName, status: 'draining' as const, executors: count },
      });
    }
  }

  const stopped: string[] = [];
  if (supervisors.length > 0) {
    await stopWorkerProcesses({ owners: supervisors, waitMs: processExitWaitMs, logger, label: 'supervisor' });
    stopped.push(`supervisor pid ${supervisors.map((holder) => holder.pid).join(', ')}`);
  }
  await stopRemainingOrchestrators({ worker, waitMs: processExitWaitMs, logger });
  if (orchestrators.length > 0) stopped.push(`orchestrator pid ${orchestrators.map((holder) => holder.pid).join(', ')}`);
  messages.push(
    stopped.length > 0
      ? `Stopped the worker of "${projectName}" (${stopped.join(', ')}).`
      : `The worker of "${projectName}" is not running.`,
  );
  return success({ messages, data: { projectName, status: stopped.length > 0 ? ('stopped' as const) : ('notRunning' as const) } });
};

async function listLiveWorkerExecutorOwners(
  executionQueue: ReturnType<typeof openExecutionQueue>,
) {
  const owners = [];
  for (const { item, owner, orphan } of await executionQueue.list('running')) {
    const isWorkerOwnedExecutor = item.dueItemId !== undefined && owner && !orphan;
    if (isWorkerOwnedExecutor && (await isOwnerProcessLive(owner))) owners.push(owner);
  }
  return owners;
}

async function stopRemainingOrchestrators(input: {
  worker: { globalConfigFolderPath: string; projectName: string };
  waitMs: number;
  logger: ReturnType<typeof createCliLogger>;
}): Promise<void> {
  const orchestratorsLeft = await listLiveWorkerProcessLockHolders({ ...input.worker, process: 'orchestrator' });
  if (orchestratorsLeft.length > 0) {
    await stopWorkerProcesses({ owners: orchestratorsLeft, waitMs: input.waitMs, logger: input.logger, label: 'orchestrator' });
  }
}

export const command = {
  handlerMaker,
  name: 'stop',
  description:
    'Stop the project\'s worker: no new executor starts, running ones finish (push included), then the worker stops. Returns at once while executors still run. Pass `--force` to stop the running executors too (nothing is pushed).',
  inputSchema,
} satisfies Command;
