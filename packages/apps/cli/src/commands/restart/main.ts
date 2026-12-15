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
    workerLogFilePath,
} from '../../utils';
import { launchOrchestrator, stopOrchestrator } from '../../utils/launchOrchestrator';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

/** How long restart waits for the live orchestrator to exit before giving up. */
const ORCHESTRATOR_STOP_WAIT_MS = 30_000;

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        daemonId: z.string().optional().describe('Ignored: restart relaunches the project\'s orchestrator'),
        lumpName: z
            .string()
            .optional()
            .describe('Ignored: restart relaunches the project\'s orchestrator'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: {
        projectName: string;
        status: 'started' | 'alreadyRunning';
        pid: number;
    };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Test override; defaults to 30 s. */
    orchestratorStopWaitMs?: number;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const {
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        orchestratorStopWaitMs = ORCHESTRATOR_STOP_WAIT_MS,
    } = injections;
    const json = input.options.json === true;
    const logger = createCliLogger({
        verbose: !!input.options.verbose,
        json,
        prefix: '[lumpcode restart]',
    });

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!localConfigResult.success) {
        return failure({ messages: [localConfigResult.data] });
    }

    const dedicatedRequired = assertDedicatedDaemonRequired({
        mode: localConfigResult.data.mode,
    });
    if (!dedicatedRequired.success) {
        return failure({
            messages: [dedicatedRequired.data.message],
            data: { code: dedicatedRequired.data.code },
        });
    }

    if (input.options.daemonId !== undefined || input.options.lumpName !== undefined) {
        logger.warn('--daemonId / --lumpName ignored: restart relaunches the project\'s orchestrator.');
    }

    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;

    const stopped = await stopOrchestrator({
        globalConfigFolderPath,
        projectName,
        waitMs: orchestratorStopWaitMs,
        logger,
    });
    if (stopped.status === 'timeout') {
        return failure({
            messages: [
                `The orchestrator of "${projectName}" (pid ${stopped.pid}) did not stop within ${orchestratorStopWaitMs / 1000}s; not relaunched.`,
            ],
        });
    }

    const launched = await launchOrchestrator({
        projectRoot,
        globalConfigFolderPath,
        projectName,
        logger,
        verbose: !!input.options.verbose,
    });
    if (!launched.success) return commandFailure(launched.data);
    if (launched.data.status === 'stopped') {
        return failure({ messages: ['The orchestrator did not detach.'] });
    }

    const stopMessage =
        stopped.status === 'stopped'
            ? `Stopped the orchestrator of "${projectName}" (pid ${stopped.pid}).`
            : `The orchestrator of "${projectName}" was not running.`;
    const startMessage =
        launched.data.status === 'started'
            ? `Orchestrator of "${projectName}" started (pid ${launched.data.pid}). Log: ${workerLogFilePath({ globalConfigFolderPath, projectName })}.`
            : `The orchestrator of "${projectName}" is already running (pid ${launched.data.pid}).`;
    return success({
        messages: [stopMessage, startMessage],
        data: { projectName, status: launched.data.status, pid: launched.data.pid },
    });
};

export const command = {
    handlerMaker,
    name: 'restart',
    description:
        'Restart the project\'s orchestrator: stop the running one (running lumps go on), then start it detached.',
    inputSchema,
} satisfies Command;
