import { spawn as nodeSpawn } from 'node:child_process';
import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    assertDedicatedDaemonRequired,
    commandFailure,
    createCliLogger,
    ensureProjectSupervisor,
    getProjectName,
    readProjectLocalConfig,
    supervisorPidPath,
    workerLogFilePath,
} from '../../utils';
import { launchOrchestrator, type LaunchOrchestratorOutput } from '../../utils/launchOrchestrator';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

/** Per-daemon options the orchestrator ignores: groups carry filters and schedules now. */
const REPLACED_BY_GROUPS = 'groups (`.lumpcode/groups/<id>.json`) replaced per-daemon filters and schedules';

const GROUP_REPLACED_FLAGS = ['include', 'exclude', 'daemonId', 'cronSetup', 'lumpName'] as const;

const SUPERVISE_ONLY_EXCLUSIVE_FLAGS = [
    'include',
    'exclude',
    'daemonId',
    'cronSetup',
    'maxParallelRun',
    'lumpName',
    'foreground',
] as const;

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        cronSetup: z
            .string()
            .optional()
            .describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        foreground: z
            .boolean()
            .optional()
            .describe('Run the orchestrator blocking in this terminal (omit to detach it)'),
        include: z
            .string()
            .optional()
            .describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        exclude: z
            .string()
            .optional()
            .describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        daemonId: z.string().optional().describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        maxParallelRun: z
            .number()
            .optional()
            .describe('Override local.json maxParallelRun for this orchestrator'),
        lumpName: z
            .string()
            .optional()
            .describe(`Ignored: ${REPLACED_BY_GROUPS}`),
        superviseOnly: z
            .boolean()
            .optional()
            .describe(
                'Start or adopt the project supervisor only (no daemon spawn or desired.json)',
            ),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type SuperviseOnlyStartOutput = {
    messages: string[];
    data: { projectName: string; supervisorPid?: number };
};

export type Output = {
    messages: string[];
    data?: {
        projectName: string;
        status: LaunchOrchestratorOutput['status'];
        pid?: number;
    };
} | SuperviseOnlyStartOutput;

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** When set (e.g. in tests), used instead of waiting for SIGINT/SIGTERM */
    waitForShutdownOverride?: () => Promise<void>;
    /** When set (e.g. in tests), used instead of `child_process.spawn` */
    spawnFn?: typeof nodeSpawn;
    /** Test-only: skip launching the project supervisor. */
    skipEnsureSupervisor?: boolean;
}

function superviseOnlyExclusiveConflicts(options: Input['options']): string[] {
    const conflicts: string[] = [];
    for (const key of SUPERVISE_ONLY_EXCLUSIVE_FLAGS) {
        const value = options[key];
        if (key === 'foreground') {
            if (value === true) {
                conflicts.push('--foreground');
            }
            continue;
        }
        if (value !== undefined) {
            conflicts.push(`--${key}`);
        }
    }
    return conflicts;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath, waitForShutdownOverride, spawnFn, skipEnsureSupervisor } =
        injections;
    const { json, verbose: cliVerbose } = input.options;
    const superviseOnly = input.options.superviseOnly === true;
    const foreground = input.options.foreground === true;
    const cliMaxParallelRun = input.options.maxParallelRun;
    const logger = createCliLogger({
        verbose: !!cliVerbose,
        json: !!json,
        prefix: '[lumpcode start]',
    });

    if (superviseOnly) {
        const conflicts = superviseOnlyExclusiveConflicts(input.options);
        if (conflicts.length > 0) {
            return failure({
                messages: [
                    `--superviseOnly cannot be combined with ${conflicts.join(', ')}.`,
                ],
            });
        }

        const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
        if (!validationResult.success) return commandFailure(validationResult.data);

        const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
        if (!localConfigResult.success) return commandFailure(localConfigResult.data);

        const dedicatedRequired = assertDedicatedDaemonRequired({
            mode: localConfigResult.data.mode,
        });
        if (!dedicatedRequired.success) {
            return failure({
                messages: [dedicatedRequired.data.message],
                data: { code: dedicatedRequired.data.code },
            });
        }

        const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
        if (!nameResult.success) return commandFailure(nameResult.data);
        const projectName = nameResult.data;

        let supervisorPid: number | undefined;
        if (!skipEnsureSupervisor) {
            const supervisorResult = await ensureProjectSupervisor({
                projectRoot,
                projectName,
                globalConfigFolderPath,
                spawnFn,
                logger,
            });
            if (!supervisorResult.success) {
                return failure({ messages: [supervisorResult.data] });
            }
            supervisorPid = supervisorResult.data.pid;
        }

        const pidHint =
            supervisorPid !== undefined
                ? `pid ${supervisorPid}`
                : `PID file: ${supervisorPidPath({ globalConfigFolderPath, projectName })}`;
        return success({
            messages: [
                `Project supervisor ready for "${projectName}" (${pidHint}). No daemon started.`,
            ],
            data: {
                projectName,
                ...(supervisorPid !== undefined ? { supervisorPid } : {}),
            },
        });
    }

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!localConfigResult.success) return commandFailure(localConfigResult.data);

    const dedicatedRequired = assertDedicatedDaemonRequired({
        mode: localConfigResult.data.mode,
    });
    if (!dedicatedRequired.success) {
        return failure({
            messages: [dedicatedRequired.data.message],
            data: { code: dedicatedRequired.data.code },
        });
    }

    if (cliMaxParallelRun !== undefined && (!Number.isInteger(cliMaxParallelRun) || cliMaxParallelRun < 1)) {
        return failure({
            messages: ['--maxParallelRun must be a positive integer.'],
        });
    }

    const ignoredFlags = GROUP_REPLACED_FLAGS.filter((key) => input.options[key] !== undefined);
    if (ignoredFlags.length > 0) {
        logger.warn(
            `${ignoredFlags.map((key) => `--${key}`).join(', ')} ignored: ${REPLACED_BY_GROUPS}.`,
        );
    }

    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;

    const launched = await launchOrchestrator({
        projectRoot,
        globalConfigFolderPath,
        projectName,
        logger,
        foreground,
        verbose: !!cliVerbose,
        ...(cliMaxParallelRun !== undefined ? { maxParallelRun: cliMaxParallelRun } : {}),
        ...(waitForShutdownOverride !== undefined ? { waitForShutdownOverride } : {}),
    });
    if (!launched.success) return commandFailure(launched.data);

    const result = launched.data;
    const logFilePath = workerLogFilePath({ globalConfigFolderPath, projectName });
    const messages =
        result.status === 'started'
            ? [`Orchestrator of "${projectName}" started (pid ${result.pid}). Log: ${logFilePath}.`]
            : result.status === 'alreadyRunning'
              ? [`The orchestrator of "${projectName}" is already running (pid ${result.pid}).`]
              : [`Stopped the orchestrator of "${projectName}".`];
    return success({
        messages,
        data: {
            projectName,
            status: result.status,
            ...('pid' in result ? { pid: result.pid } : {}),
        },
    });
};

export const command = {
    handlerMaker,
    name: 'start',
    description:
        'Start the project\'s orchestrator, which runs the lumps of the groups in `.lumpcode/groups/` on their schedules (detached, output in worker.log). Pass `--foreground` to run it blocking in this terminal. Pass `--superviseOnly` to start the project supervisor only.',
    inputSchema,
} satisfies Command;
