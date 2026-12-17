import { spawn as nodeSpawn } from 'node:child_process';
import * as z from 'zod';

import { failure } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { commandFailure, completeLogTail, followableTailOptionFields, getProjectName, legacyDaemonConfigWarning, readProjectLocalConfig, workerLogFilePath } from '../../utils';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        process: z
            .string()
            .optional()
            .describe('Keep the lines of one process: supervisor, orchestrator (all its loops), orchestrator:tick, orchestrator:planner, orchestrator:dispatcher, executor (every executor)'),
        execution: z.string().optional().describe('Keep the lines quoting this LumpExecution (or due item) id'),
        ...followableTailOptionFields,
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: { logFilePath: string; lines: string[] };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    spawnFn?: typeof nodeSpawn;
    /** Tests: where filtered followed lines go. */
    write?: (text: string) => void;
}

/** `<ISO time> [<process>] <LEVEL> <text>`: the process name a worker.log line carries. */
const LINE_PROCESS = /^\S+ \[([^\]]+)\] /;

/**
 * `--process <name>` keeps the lines whose process is `name` or one of its parts:
 * `orchestrator` matches `orchestrator:tick`, `executor` matches every `executor <id>`.
 */
export function workerLogLineFilter(input: { process?: string; execution?: string }): ((line: string) => boolean) | undefined {
    const { process: name, execution } = input;
    if (name === undefined && execution === undefined) return undefined;
    return (line) => {
        if (execution !== undefined && !line.includes(execution)) return false;
        if (name === undefined) return true;
        const lineProcess = LINE_PROCESS.exec(line)?.[1];
        return lineProcess !== undefined && (lineProcess === name || lineProcess.startsWith(`${name}:`) || lineProcess.startsWith(`${name} `));
    };
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;
    if (input.options.process !== undefined && input.options.process.trim() === '') {
        return failure({ messages: ['--process needs a process name (supervisor, orchestrator, executor).'] });
    }

    const localConfig = await readProjectLocalConfig({ localConfigFolderPath });
    const legacyWarning = localConfig.success ? await legacyDaemonConfigWarning({ projectRoot, localConfig: localConfig.data }) : undefined;
    // stderr, before the tail, so followed and `--json` output stay clean.
    if (legacyWarning) process.stderr.write(`Warning: ${legacyWarning}\n`);

    const logFilePath = workerLogFilePath({ globalConfigFolderPath, projectName });
    const filter = workerLogLineFilter({ process: input.options.process, execution: input.options.execution });
    return completeLogTail({
        filePath: logFilePath,
        lines: input.options.lines,
        noFollow: input.options.noFollow === true,
        ...(injections.spawnFn ? { spawnFn: injections.spawnFn } : {}),
        ...(filter ? { filter } : {}),
        ...(injections.write ? { write: injections.write } : {}),
        missingMessage: `No worker log for "${projectName}" at ${logFilePath}: the worker never ran on this machine. Start it with \`lumpcode start\`.`,
        followedMessage: 'Stopped following the worker log.',
        data: (lines) => ({ logFilePath, lines }),
    });
};

export const command = {
    handlerMaker,
    name: 'worker-log',
    description:
        'Print the project\'s worker log (every process, one line each, prefixed by its process name), following it live by default. Pass --process or --execution to filter, --lines to limit the first lines, --noFollow to print and exit.',
    inputSchema,
} satisfies Command;
