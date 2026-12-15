import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { DAEMON_FORCE_STOP_WAIT_MS, DAEMON_IDLE_STOP_WAIT_MS } from '../../consts';
import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    createCliLogger,
    daemonsDirPath,
    getProjectName,
    resolveDaemonCommandScope,
    stopOneDaemon,
    stopOneDaemonCliFailure,
    stoppedDaemonCliMessage,
} from '../../utils';
import { commandFailure } from '../../utils/commandFailure';
import { stopOrchestrator } from '../../utils/launchOrchestrator';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
import { stopAllProjectDaemons } from './stopAllProjectDaemons';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        daemonId: z.string().optional().describe('Stop the daemon with this id'),
        lumpName: z
            .string()
            .optional()
            .describe('Deprecated: treated as --daemonId'),
        force: z
            .boolean()
            .optional()
            .describe('Force-stop the daemon and its child processes (SIGKILL / taskkill)'),
        all: z
            .boolean()
            .optional()
            .describe('Stop the orchestrator and every start-daemon for this project, then the supervisor'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: Record<string, unknown>;
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Test override; defaults to 30 s. */
    orchestratorStopWaitMs?: number;
}

/** How long stop waits for the orchestrator to exit (interim until the supervisor ticket). */
const ORCHESTRATOR_STOP_WAIT_MS = 30_000;

type OrchestratorStop = Awaited<ReturnType<typeof stopOrchestrator>>;

/** One line on the orchestrator, or none when it was not running. */
function orchestratorStopMessage(stop: OrchestratorStop, projectName: string): string[] {
    if (stop.status === 'notRunning') return [];
    if (stop.status === 'timeout') {
        return [`The orchestrator of "${projectName}" (pid ${stop.pid}) got SIGTERM but has not exited yet.`];
    }
    return [`Stopped the orchestrator of "${projectName}" (pid ${stop.pid}).`];
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const {
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        orchestratorStopWaitMs = ORCHESTRATOR_STOP_WAIT_MS,
    } = injections;
    const force = input.options.force === true;
    const all = input.options.all === true;
    const logger = createCliLogger({
        verbose: !!input.options.verbose,
        json: !!input.options.json,
        prefix: '[lumpcode stop]',
    });

    if (all && (input.options.daemonId?.trim() || input.options.lumpName?.trim())) {
        return failure({
            messages: ['Pass only one of --all and --daemonId.'],
        });
    }

    if (all) {
        const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
        if (!validationResult.success) return commandFailure(validationResult.data);
        const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
        if (!nameResult.success) return commandFailure(nameResult.data);
        const projectName = nameResult.data;
        const orchestrator = await stopOrchestrator({
            globalConfigFolderPath,
            projectName,
            waitMs: orchestratorStopWaitMs,
            logger,
        });
        const stopAll = await stopAllProjectDaemons({
            projectName,
            daemonsDir: daemonsDirPath({ globalConfigFolderPath }),
            globalConfigFolderPath,
            force,
            logger,
        });
        if (!stopAll.success) {
            return failure({ messages: [stopAll.data] });
        }
        return success({
            messages: [
                ...orchestratorStopMessage(orchestrator, projectName),
                stopAll.data.supervisorStopped
                    ? `Stopped all Lumpcode daemons and the supervisor for "${projectName}".`
                    : `Stopped all Lumpcode daemons for "${projectName}".`,
            ],
        });
    }

    const scopeResult = await resolveDaemonCommandScope({
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        daemonId: input.options.daemonId,
        lumpName: input.options.lumpName,
        logger,
    });
    if (!scopeResult.success) return scopeResult;
    const { daemonId, scopeLabel, paths } = scopeResult.data;
    const { pidFilePath, metaFilePath, desiredFilePath, projectName } = paths;

    const orchestrator = await stopOrchestrator({
        globalConfigFolderPath,
        projectName,
        waitMs: orchestratorStopWaitMs,
        logger,
    });
    const orchestratorMessages = orchestratorStopMessage(orchestrator, projectName);

    const waitMs = force ? DAEMON_FORCE_STOP_WAIT_MS : DAEMON_IDLE_STOP_WAIT_MS;
    const stopped = await stopOneDaemon({
        pidFilePath,
        metaFilePath,
        desiredFilePath,
        globalConfigFolderPath,
        force,
        waitMs,
        logger,
    });

    // No legacy daemon to stop is fine once the orchestrator was the one running.
    if ((stopped.status === 'missing' || stopped.status === 'stale') && orchestrator.status !== 'notRunning') {
        return orchestrator.status === 'stopped'
            ? success({ messages: orchestratorMessages })
            : failure({ messages: orchestratorMessages });
    }
    if (stopped.status !== 'stopped') {
        return stopOneDaemonCliFailure(stopped, {
            projectName,
            daemonId,
            scopeLabel,
            pidFilePath,
            metaFilePath,
            force,
            waitMs,
        });
    }

    return success({
        messages: [
            ...orchestratorMessages,
            stoppedDaemonCliMessage({
                force,
                daemonId,
                projectName,
                scopeLabel,
                pid: stopped.pid,
            }),
        ],
    });
};

export const command = {
    handlerMaker,
    name: 'stop',
    description:
        'Stop the project\'s orchestrator (running lumps go on) and a background Lumpcode daemon for this project (reads PID from ~/.lumpcode/daemons/). Pass `--daemonId` to select a daemon (default: global). Pass `--all` to stop the orchestrator and every start-daemon, then the supervisor. Pass `--force` for immediate process-tree kill.',
    inputSchema,
} satisfies Command;
