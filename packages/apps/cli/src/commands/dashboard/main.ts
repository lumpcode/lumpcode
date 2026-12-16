import * as z from 'zod';

import { failure, success } from '@lumpcode/core';
import { isLoopbackBind, startDashboardServer, type DashboardStatus } from '@lumpcode/dashboard';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { assertDedicatedWorkerRequired, createCliLogger, sharedModeNoWorkerMessage, getProjectName, readProjectLocalConfig, readWorkerStatus, type WorkerStatus } from '../../utils';
import { commandFailure } from '../../utils/commandFailure';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const DASHBOARD_DEFAULT_PORT = 4747;
const DASHBOARD_DEFAULT_BIND = '127.0.0.1';

export const SHARED_MODE_DASHBOARD_MESSAGE = sharedModeNoWorkerMessage('dashboard');

/** The dashboard renders `worker-status`: the CLI shape must stay assignable to the page's. */
const workerStatusIsDashboardStatus = (status: WorkerStatus): DashboardStatus => status;

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        port: z.number().int().min(1).max(65535).optional().describe('TCP port to listen on (default 4747)'),
        bind: z.string().min(1).optional().describe('Address to listen on (default 127.0.0.1)'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: {
        url?: string;
        bindWarning?: string;
        code?: 'sharedModeNoWorker' | 'portInUse';
    };
    printed?: boolean;
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Test seam. Production waits for SIGINT or SIGTERM. */
    waitForShutdownOverride?: () => Promise<void>;
}

export function resolveDashboardListen(options: { port?: number; bind?: string }): { port: number; bind: string } {
    return {
        port: options.port ?? DASHBOARD_DEFAULT_PORT,
        bind: options.bind ?? DASHBOARD_DEFAULT_BIND,
    };
}

function waitForProcessSignal(): Promise<void> {
    return new Promise((resolve) => {
        const onSignal = () => {
            process.off('SIGINT', onSignal);
            process.off('SIGTERM', onSignal);
            resolve();
        };
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
    });
}

function bindWarningFor(bind: string): string | undefined {
    if (isLoopbackBind(bind)) return undefined;
    return `Warning: the dashboard is reachable on ${bind} with no authentication.`;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath, waitForShutdownOverride } = injections;
    const logger = createCliLogger({
        verbose: !!input.options.verbose,
        json: !!input.options.json,
        prefix: '[lumpcode dashboard]',
    });

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const localConfigResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!localConfigResult.success) return commandFailure(localConfigResult.data);

    const dedicatedRequired = assertDedicatedWorkerRequired({ mode: localConfigResult.data.mode, command: 'dashboard' });
    if (!dedicatedRequired.success) {
        return failure({ messages: [dedicatedRequired.data.message], data: { code: dedicatedRequired.data.code } });
    }
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;
    const localConfig = localConfigResult.data;

    const { port, bind } = resolveDashboardListen(input.options);

    let started: Awaited<ReturnType<typeof startDashboardServer>>;
    try {
        started = await startDashboardServer({
            port,
            bind,
            readStatus: async () => {
                try {
                    const status = await readWorkerStatus({ globalConfigFolderPath, projectName, localConfig });
                    return { ok: true, status: workerStatusIsDashboardStatus(status) };
                } catch (error: unknown) {
                    const message = error instanceof Error ? error.message : String(error);
                    logger.verbose(message);
                    return { ok: false, message };
                }
            },
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return commandFailure(message);
    }

    if (!started.success) {
        return failure({
            messages: [started.data.message],
            data: { code: started.data.code },
        });
    }

    const { url, close } = started.data;
    const bindWarning = bindWarningFor(bind);
    const messages = [`Dashboard: ${url}`];
    if (bindWarning !== undefined) messages.push(bindWarning);
    const data = {
        url,
        ...(bindWarning !== undefined ? { bindWarning } : {}),
    };

    if (input.options.json) {
        console.log(JSON.stringify({ messages, data }));
    } else {
        for (const line of messages) console.log(line);
    }

    try {
        if (waitForShutdownOverride !== undefined) {
            await waitForShutdownOverride();
        } else {
            await waitForProcessSignal();
        }
    } finally {
        try {
            await close();
        } catch (error: unknown) {
            logger.verbose(error instanceof Error ? error.message : String(error));
        }
    }

    return success({ messages, data, printed: true });
};

export const command = {
    handlerMaker,
    name: 'dashboard',
    description:
        'Serve a read-only page of the project\'s worker status (what `worker-status` prints). Dedicated-only. Stays in the foreground until Ctrl+C.',
    inputSchema,
} satisfies Command;
