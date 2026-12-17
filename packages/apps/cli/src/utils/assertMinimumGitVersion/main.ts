import { execFile } from 'node:child_process';

import { failure, success, type Failure, type Success } from '@lumpcode/core';

import { MINIMUM_GIT_VERSION } from '../../consts';

function parseVersion(text: string): number[] | undefined {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : undefined;
}

/**
 * Checks a `git --version` output (`git version 2.39.3 (Apple Git-145)`) against
 * `MINIMUM_GIT_VERSION` (2.33: `git worktree add --lock --reason`). The Failure names both versions.
 */
export function checkGitVersionOutput(output: string, minimum = MINIMUM_GIT_VERSION): Success<string> | Failure<string> {
    const installed = parseVersion(output);
    const wanted = parseVersion(minimum)!;
    if (!installed) return failure(`Cannot read the git version from "${output.trim()}"; the worker needs git ${minimum} or later.`);
    const shown = installed.join('.');
    for (let i = 0; i < 3; i++) {
        if (installed[i]! > wanted[i]!) return success(shown);
        if (installed[i]! < wanted[i]!) {
            return failure(`git ${shown} is installed; the worker needs git ${minimum} or later (git worktree add --lock --reason).`);
        }
    }
    return success(shown);
}

/** Runs `git --version` (with `env`, so tests can stub git on the PATH) and checks it against the minimum. */
export function assertMinimumGitVersion(input: { env?: NodeJS.ProcessEnv } = {}): Promise<Success<string> | Failure<string>> {
    return new Promise((resolve) => {
        execFile('git', ['--version'], { env: input.env ?? process.env, timeout: 10_000 }, (error, stdout) => {
            if (error) return resolve(failure(`Cannot run git --version: ${error.message}; the worker needs git ${MINIMUM_GIT_VERSION} or later.`));
            resolve(checkGitVersionOutput(String(stdout)));
        });
    });
}
