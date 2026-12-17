import { execBinary, failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import { REFRESH_COMMAND_TIMEOUT_MS } from '../../consts';

/**
 * Runs the merged `refreshCommand` in `cwd` with `LUMPCODE_PROJECT_ROOT` set to the main
 * worktree. Never holds the git lock: callers run it after their git section. Its process
 * group is killed on timeout or abort. The failure is the command's error message.
 */
export async function runRefreshCommand(input: {
    cwd: string;
    command: string;
    /** The main worktree, exported as `LUMPCODE_PROJECT_ROOT`. */
    projectRoot: string;
    logger: Logger;
    /** Default 15 minutes. */
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Log label after `refreshCommand`. Default `in <cwd>`. */
    label?: string;
}): Promise<Success<void> | Failure<string>> {
    const { cwd, command, projectRoot, logger, timeoutMs = REFRESH_COMMAND_TIMEOUT_MS, signal } = input;
    const label = input.label ?? `in ${cwd}`;
    logger.info(`refreshCommand ${label}: ${command}`);
    const isWin = process.platform === 'win32';
    const result = await execBinary({
        binaryPath: isWin ? 'cmd.exe' : '/bin/sh',
        args: isWin ? ['/d', '/s', '/c', command] : ['-c', command],
        cwd,
        env: { ...process.env, LUMPCODE_PROJECT_ROOT: projectRoot },
        timeoutMillis: timeoutMs,
        stdio: 'ignore',
        isolation: { kind: 'processGroup' },
        ...(signal ? { signal } : {}),
    });
    if (!result.success) return failure(result.data.message);
    logger.info(`refreshCommand ${label}: ok`);
    return success(undefined);
}
