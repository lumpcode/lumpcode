import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    assertDedicatedWorkerRequired,
    commandFailure,
    createCliLogger,
    getProjectName,
    legacyDaemonConfigWarning,
    readProjectLocalConfig,
    REMOVED_CLI_OPTIONS,
    startWorker,
    workerLogFilePath,
    type StartWorkerOutput,
} from '../../utils';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

/** Options removed in 0.12.0 and what replaces each (`main` fails on them before parsing); hidden from `--help`. */
const REMOVED_OPTIONS = REMOVED_CLI_OPTIONS.start!;

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        maxParallelRun: z
            .number()
            .optional()
            .describe('Override local.json maxParallelRun for this worker (kept by restart; stop then start without it to drop it)'),
        cronSetup: z.string().optional().describe(`Removed: ${REMOVED_OPTIONS['cronSetup']}`),
        include: z.string().optional().describe(`Removed: ${REMOVED_OPTIONS['include']}`),
        exclude: z.string().optional().describe(`Removed: ${REMOVED_OPTIONS['exclude']}`),
        daemonId: z.string().optional().describe(`Removed: ${REMOVED_OPTIONS['daemonId']}`),
        lumpName: z.string().optional().describe(`Removed: ${REMOVED_OPTIONS['lumpName']}`),
        superviseOnly: z.boolean().optional().describe(`Removed: ${REMOVED_OPTIONS['superviseOnly']}`),
        foreground: z.boolean().optional().describe(`Removed: ${REMOVED_OPTIONS['foreground']}`),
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

    const removed = Object.keys(REMOVED_OPTIONS).filter((key) => (input.options as Record<string, unknown>)[key] !== undefined);
    if (removed.length > 0) {
        return failure({ messages: removed.map((key) => `--${key} was removed in 0.12.0: ${REMOVED_OPTIONS[key]}.`) });
    }

    const dedicatedRequired = assertDedicatedWorkerRequired({ mode: localConfigResult.data.mode, command: 'start' });
    if (!dedicatedRequired.success) {
        return failure({ messages: [dedicatedRequired.data.message], data: { code: dedicatedRequired.data.code } });
    }

    if (cliMaxParallelRun !== undefined && (!Number.isInteger(cliMaxParallelRun) || cliMaxParallelRun < 1)) {
        return failure({ messages: ['--maxParallelRun must be a positive integer.'] });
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
    const legacyWarning = await legacyDaemonConfigWarning({ projectRoot, localConfig: localConfigResult.data });
    const messages = [
        ...(legacyWarning ? [`Warning: ${legacyWarning}`] : []),
        status === 'started'
            ? `The worker of "${projectName}" started (pid ${pid}). Follow it with \`lumpcode worker-status\` and \`lumpcode worker-log\` (${logFilePath}).`
            : `The worker of "${projectName}" is already running (pid ${pid}).`,
    ];
    return success({ messages, data: { projectName, status, pid } });
};

export const command = {
    handlerMaker,
    name: 'start',
    description:
        'Start the project\'s worker (detached, output in worker.log): its supervisor keeps the orchestrator alive, which runs the lumps of the groups in `.lumpcode/groups/` on their schedules. Pass `--maxParallelRun` to override local.json.',
    inputSchema,
} satisfies Command;
