import {
    execAsync,
    failure,
    shellSingleQuote,
    success,
    type Failure,
    type GitAddCommitFn,
    type GitDiscardFn,
    type GitPushFn,
    type Success,
} from '@lumpcode/core';

import {
    type GitCommonDirLockContext,
    withGitCommonDirLock,
} from '../gitCommonDirLock';

/**
 * CLI-owned git injectors: locked add+commit, discard and push.
 * Return `success(undefined)` so core skips execAsync (work already done).
 * Supported path returns `failure(msg)` — no throws.
 */
export function makeGatedGitFns(input: {
    gitLock: GitCommonDirLockContext;
}): {
    gitAddCommitFn: GitAddCommitFn;
    gitDiscardFn: GitDiscardFn;
    gitPushFn: GitPushFn;
} {
    const { gitLock } = input;

    const gitAddCommitFn: GitAddCommitFn = async (fnInput) => {
        const addCmd = 'git add .';
        const commitCmd =
            `git commit --allow-empty -m ${shellSingleQuote(fnInput.commitMessage)}`;
        const locked = await withGitCommonDirLock({
            lock: { ...gitLock, gitCwd: fnInput.workspacePath },
            fn: async (): Promise<Success<undefined> | Failure<string>> => {
                const addResult = await execAsync(addCmd, { cwd: fnInput.workspacePath });
                if (!addResult.success) {
                    return failure(addResult.data.message);
                }
                const commitResult = await execAsync(commitCmd, { cwd: fnInput.workspacePath });
                if (!commitResult.success) {
                    return failure(commitResult.data.message);
                }
                return success(undefined);
            },
        });
        if (!locked.success) {
            return failure(
                typeof locked.data === 'string' ? locked.data : locked.data.message,
            );
        }
        return locked.data;
    };

    // push: false: back to the commit the context started from (the previous context's), so a
    // commit the workflow made itself goes too; no -x, ignored files survive.
    const gitDiscardFn: GitDiscardFn = async (fnInput) => {
        const resetCmd = fnInput.headBeforeContext
            ? `git reset --hard ${shellSingleQuote(fnInput.headBeforeContext)}`
            : 'git reset --hard';
        const locked = await withGitCommonDirLock({
            lock: { ...gitLock, gitCwd: fnInput.workspacePath },
            fn: async (): Promise<Success<undefined> | Failure<string>> => {
                for (const command of [resetCmd, 'git clean -fd']) {
                    const result = await execAsync(command, { cwd: fnInput.workspacePath });
                    if (!result.success) {
                        return failure(result.data.message);
                    }
                }
                return success(undefined);
            },
        });
        if (!locked.success) {
            return failure(
                typeof locked.data === 'string' ? locked.data : locked.data.message,
            );
        }
        return locked.data;
    };

    const gitPushFn: GitPushFn = async (fnInput) => {
        const pushCmd = `git push origin ${shellSingleQuote(fnInput.branchName)}`;
        const locked = await withGitCommonDirLock({
            lock: { ...gitLock, gitCwd: fnInput.workspacePath },
            fn: async (): Promise<Success<undefined> | Failure<string>> => {
                const pushResult = await execAsync(pushCmd, { cwd: fnInput.workspacePath });
                if (!pushResult.success) {
                    return failure(pushResult.data.message);
                }
                return success(undefined);
            },
        });
        if (!locked.success) {
            return failure(
                typeof locked.data === 'string' ? locked.data : locked.data.message,
            );
        }
        return locked.data;
    };

    return { gitAddCommitFn, gitDiscardFn, gitPushFn };
}
