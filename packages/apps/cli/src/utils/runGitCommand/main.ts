import { execFile } from 'node:child_process';

import { type Failure, failure, type Success, success } from '@lumpcode/core';

const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Runs `git <args>` in `cwd` without a terminal prompt. Resolves stdout (untrimmed), or a
 * Failure carrying stderr; never rejects. `timeoutMs` SIGKILLs a hung git.
 */
export function runGitCommand(input: { cwd: string; args: string[]; timeoutMs?: number; signal?: AbortSignal }): Promise<Success<string> | Failure<string>> {
  const { cwd, args, timeoutMs, signal } = input;
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: GIT_MAX_BUFFER,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        ...(timeoutMs !== undefined ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}),
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(success(String(stdout)));
        const timedOut = timeoutMs !== undefined && (error as { killed?: boolean }).killed === true;
        resolve(failure(timedOut ? `git ${args[0]} timed out after ${timeoutMs} ms` : `git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`));
      },
    );
  });
}
