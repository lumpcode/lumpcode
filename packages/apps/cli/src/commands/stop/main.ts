import * as z from 'zod';

import { success } from '@lumpcode/core';

import { EXECUTOR_FORCE_STOP_WAIT_MS, WORKER_PROCESS_EXIT_WAIT_MS } from '../../consts';
import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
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

const IGNORED = 'Ignored: stop stops the project\'s worker';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        daemonId: z.string().optional().describe(IGNORED),
        lumpName: z.string().optional().describe(IGNORED),
        force: z
            .boolean()
            .optional()
            .describe('Also stop the worker\'s running executors (their agents are stopped, nothing is pushed) instead of draining'),
        all: z.boolean().optional().describe(IGNORED),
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

    // 0.11 processes (decision 17): SIGTERM with the 0.11 wait, then their files go.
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

    // Only start, stop and restart write desired: the dispatcher starts no new executor from now on.
    await writeWorkerState({
        ...worker,
        state: stateData
            ? { ...stateData, desired: 'stopped' }
            : { version: 1, desired: 'stopped', projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION },
    });

    const executionQueue = openExecutionQueue(worker);
    if (force) {
        // The worker's executors only (a dueItemId): a `lumpcode run` is never touched (decision 14).
        const owners = [];
        for (const { item, owner } of await executionQueue.list('running')) {
            if (item.dueItemId !== undefined && owner && (await isOwnerProcessLive(owner))) owners.push(owner);
        }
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
                    `Draining: ${count} executor(s) running, the worker of "${projectName}" stops when they end; follow it in ${workerLogFilePath(worker)}.`,
                ],
                data: { projectName, status: 'draining' as const, executors: count },
            });
        }
    }

    // The supervisor stops its orchestrator; an orchestrator still alive after it (or without one) is stopped here.
    const stopped: string[] = [];
    if (supervisors.length > 0) {
        await stopWorkerProcesses({ owners: supervisors, waitMs: processExitWaitMs, logger, label: 'supervisor' });
        stopped.push(`supervisor pid ${supervisors.map((holder) => holder.pid).join(', ')}`);
    }
    const orchestratorsLeft = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
    if (orchestratorsLeft.length > 0) {
        await stopWorkerProcesses({ owners: orchestratorsLeft, waitMs: processExitWaitMs, logger, label: 'orchestrator' });
    }
    if (orchestrators.length > 0) stopped.push(`orchestrator pid ${orchestrators.map((holder) => holder.pid).join(', ')}`);
    messages.push(
        stopped.length > 0
            ? `Stopped the worker of "${projectName}" (${stopped.join(', ')}).`
            : `The worker of "${projectName}" is not running.`,
    );
    return success({ messages, data: { projectName, status: stopped.length > 0 ? ('stopped' as const) : ('notRunning' as const) } });
};

export const command = {
    handlerMaker,
    name: 'stop',
    description:
        'Stop the project\'s worker: no new executor starts, running ones finish (push included), then the worker stops. Returns at once while executors still run. Pass `--force` to stop the running executors too (nothing is pushed).',
    inputSchema,
} satisfies Command;
