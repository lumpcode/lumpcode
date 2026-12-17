import { appendFileSync, mkdirSync } from 'node:fs';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import { workerLogFilePath } from '../workerPaths';

type WorkerLogLevel = 'ERROR' | 'WARN' | 'INFO' | 'VERBOSE';

/**
 * Appends one message to `worker.log` as whole lines `<ISO time> [<process>] <LEVEL> <text>`, in
 * one append call, so concurrent writers (executors, long-lived processes) never interleave
 * inside a line. Never throws: a log that cannot be written must not stop the work.
 */
export function appendWorkerLogLine(input: {
    filePath: string;
    process: string;
    level: WorkerLogLevel;
    message: string;
}): void {
    const at = new Date().toISOString();
    const lines = input.message.split(/\r?\n/).map((text) => `${at} [${input.process}] ${input.level} ${text}\n`);
    try {
        mkdirSync(path.dirname(input.filePath), { recursive: true });
        appendFileSync(input.filePath, lines.join(''));
    } catch {
        // Best effort.
    }
}

/** A core Logger writing to the project's `worker.log` with the `[<process>]` prefix (`executor <lumpExecutionId>`). */
export function createWorkerLogLogger(input: {
    globalConfigFolderPath: string;
    projectName: string;
    process: string;
    verbose?: boolean;
}): Logger {
    const filePath = workerLogFilePath(input);
    const make = (prefix: string): Logger => {
        const write = (level: WorkerLogLevel) => (message: string) =>
            appendWorkerLogLine({ filePath, process: input.process, level, message: `${prefix}${message}` });
        return {
            error: write('ERROR'),
            warn: write('WARN'),
            info: write('INFO'),
            verbose: input.verbose ? write('VERBOSE') : () => undefined,
            child: (childPrefix) => make(`${prefix}${childPrefix} `),
        };
    };
    return make('');
}
