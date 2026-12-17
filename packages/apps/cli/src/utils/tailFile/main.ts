import { spawn as nodeSpawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';

import { failure, nodeErrnoCode, success, type Failure, type Success } from '@lumpcode/core';

export const DEFAULT_TAIL_LINES = 10;

export async function tailFile(input: {
    filePath: string;
    lines: number;
    follow: boolean;
    spawnFn?: typeof nodeSpawn;
    /** Keeps only the lines it accepts, in the initial lines (counted after filtering) and in followed ones. */
    filter?: (line: string) => boolean;
    /** Where filtered follow output goes. Default stdout. */
    write?: (text: string) => void;
}): Promise<Success<{ lines: string[] }> | Success<{ followed: true }> | Failure<string>> {
    const { filePath, lines, follow, spawnFn, filter } = input;
    try {
        await access(filePath);
    } catch (error: unknown) {
        if (nodeErrnoCode(error) === 'ENOENT') {
            return failure(`File not found: ${filePath}`);
        }
        return failure(`Cannot read file ${filePath}: ${String(error)}`);
    }

    if (!follow) {
        return readFileLines({ filePath, lines, filter });
    }

    const spawnImpl = spawnFn ?? nodeSpawn;
    let args = buildFollowArgs(filePath, lines);
    let onLine: ((line: string) => void) | undefined;
    if (filter) {
        // Print the filtered initial lines from one read, then follow from the byte after it, so
        // no line is lost or printed twice between the two.
        const write = input.write ?? ((text: string) => void process.stdout.write(text));
        let content: Buffer;
        try {
            content = await readFile(filePath);
        } catch (error: unknown) {
            return failure(`Cannot read file ${filePath}: ${String(error)}`);
        }
        const kept = splitOutputLines(content.toString('utf-8')).filter(filter);
        const initial = lines === 0 ? kept : kept.slice(-lines);
        if (initial.length > 0) write(`${initial.join('\n')}\n`);
        args = ['-c', `+${content.length + 1}`, '-f', filePath];
        onLine = (line) => {
            if (filter(line)) write(`${line}\n`);
        };
    }
    const followResult = await runTailFollow({
        spawnFn: spawnImpl,
        args,
        attachProcessSignals: spawnFn === undefined,
        ...(onLine ? { onLine } : {}),
    });
    if ('error' in followResult) {
        return failure(followResult.error);
    }
    return success<{ followed: true }>({ followed: true });
}

function buildFollowArgs(filePath: string, lines: number): string[] {
    const count = lines === 0 ? '+1' : String(lines);
    return ['-n', count, '-f', filePath];
}

function splitOutputLines(text: string): string[] {
    return text === '' ? [] : text.replace(/\n$/, '').split('\n');
}

async function readFileLines(input: {
    filePath: string;
    lines: number;
    filter?: (line: string) => boolean;
}): Promise<Success<{ lines: string[] }> | Failure<string>> {
    let text: string;
    try {
        text = await readFile(input.filePath, 'utf-8');
    } catch (error: unknown) {
        return failure(`Cannot read file ${input.filePath}: ${String(error)}`);
    }
    const allLines = input.filter ? splitOutputLines(text).filter(input.filter) : splitOutputLines(text);
    const lines = input.lines === 0 ? allLines : allLines.slice(-input.lines);
    return success({ lines });
}

function runTailFollow(input: {
    spawnFn: typeof nodeSpawn;
    args: string[];
    attachProcessSignals: boolean;
    /** When set, tail's stdout is piped and each complete line goes here. */
    onLine?: (line: string) => void;
}): Promise<{ ok: true } | { error: string }> {
    const { spawnFn, args, attachProcessSignals, onLine } = input;
    return new Promise((resolve) => {
        const child = spawnFn('tail', args, { stdio: ['ignore', onLine ? 'pipe' : 'inherit', 'inherit'] });
        if (onLine && child.stdout) {
            let pending = '';
            child.stdout.setEncoding('utf-8');
            child.stdout.on('data', (chunk: string) => {
                pending += chunk;
                const parts = pending.split('\n');
                pending = parts.pop() ?? '';
                for (const line of parts) onLine(line);
            });
        }
        const onSignal = () => {
            child.kill('SIGTERM');
        };
        const detachSignals = () => {
            if (!attachProcessSignals) return;
            process.off('SIGINT', onSignal);
            process.off('SIGTERM', onSignal);
        };
        if (attachProcessSignals) {
            process.once('SIGINT', onSignal);
            process.once('SIGTERM', onSignal);
        }
        child.on('error', (err) => {
            detachSignals();
            resolve({ error: `Could not run tail: ${err.message}` });
        });
        child.on('close', (code, signal) => {
            detachSignals();
            if (code !== 0 && signal !== 'SIGINT' && signal !== 'SIGTERM') {
                resolve({ error: `tail exited with code ${code ?? 'unknown'}` });
                return;
            }
            resolve({ ok: true });
        });
    });
}
