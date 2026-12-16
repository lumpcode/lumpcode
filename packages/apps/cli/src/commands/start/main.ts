import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    assertDedicatedDaemonRequired,
    commandFailure,
    createCliLogger,
    getProjectName,
    readProjectLocalConfig,
    startWorker,
    workerLogFilePath,
    type StartWorkerOutput,
} from '../../utils';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

/** Per-daemon options the worker ignores: groups carry filters and schedules now. */
const REPLACED_BY_GROUPS = 'groups (`.lumpcode/groups/<id>.json`) replaced per-daemon filters and schedules';

const GROUP_REPLACED_FLAGS = ['include', 'exclude', 'daemonId', 'cronSetup', 'lumpName', 'superviseOnly'] as const;

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        cronSetup: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        foreground: z.boolean().optional().describe('Removed: run `lumpcode start` and read worker.log'),
        include: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        exclude: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        daemonId: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        maxParallelRun: z
            .number()
            .optional()
            .describe('Override local.json maxParallelRun for this worker (kept by restart; stop then start without it to drop it)'),
        lumpName: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        superviseOnly: z.boolean().optional().describe('Ignored: start launches the worker\'s supervisor'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: {
        projectName: string;
        status: StartWorkerOutput['status'];
        /** The supervisor's pid. */
        pid: number;
    };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Tests: the script the supervisor launch runs (the unit suite has no CLI bundle), the lock wait, the env. */
    entryScript?: string;
    lockWaitMs?: number;
    env?: NodeJS.ProcessEnv;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const { json, verbose: cliVerbose } = input.options;
    const cliMaxParallelRun = input.options.maxParallelRun;
    const logger = createCliLogger({ verbose: !!cliVerbose, json: !!json, prefix: '[lumpcode start]' });

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!localConfigResult.success) return commandFailure(localConfigResult.data);

    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;
    const logFilePath = workerLogFilePath({ globalConfigFolderPath, projectName });

    if (input.options.foreground === true) {
        // `migration-and-docs` moves this to removedCliNameMessage with `worker-log`.
        return failure({ messages: [`--foreground was removed: run \`lumpcode start\` and read ${logFilePath}.`] });
    }

    const dedicatedRequired = assertDedicatedDaemonRequired({ mode: localConfigResult.data.mode });
    if (!dedicatedRequired.success) {
        return failure({ messages: [dedicatedRequired.data.message], data: { code: dedicatedRequired.data.code } });
    }

    if (cliMaxParallelRun !== undefined && (!Number.isInteger(cliMaxParallelRun) || cliMaxParallelRun < 1)) {
        return failure({ messages: ['--maxParallelRun must be a positive integer.'] });
    }

    const ignoredFlags = GROUP_REPLACED_FLAGS.filter((key) => input.options[key] !== undefined);
    if (ignoredFlags.length > 0) {
        logger.warn(`${ignoredFlags.map((key) => `--${key}`).join(', ')} ignored: ${REPLACED_BY_GROUPS}.`);
    }

    const started = await startWorker({
        projectRoot,
        globalConfigFolderPath,
        projectName,
        logger,
        ...(cliMaxParallelRun !== undefined ? { maxParallelRun: cliMaxParallelRun } : {}),
        ...(cliVerbose ? { verbose: true } : {}),
        ...(injections.entryScript ? { entryScript: injections.entryScript } : {}),
        ...(injections.lockWaitMs !== undefined ? { lockWaitMs: injections.lockWaitMs } : {}),
        ...(injections.env ? { env: injections.env } : {}),
    });
    if (!started.success) return commandFailure(started.data);

    const { status, pid } = started.data;
    const messages =
        status === 'started'
            ? [`The worker of "${projectName}" started (supervisor pid ${pid}). Log: ${logFilePath}.`]
            : [`The worker of "${projectName}" is already running (supervisor pid ${pid}).`];
    return success({ messages, data: { projectName, status, pid } });
};

export const command = {
    handlerMaker,
    name: 'start',
    description:
        'Start the project\'s worker (detached, output in worker.log): its supervisor keeps the orchestrator alive, which runs the lumps of the groups in `.lumpcode/groups/` on their schedules. Pass `--maxParallelRun` to override local.json.',
    inputSchema,
} satisfies Command;
