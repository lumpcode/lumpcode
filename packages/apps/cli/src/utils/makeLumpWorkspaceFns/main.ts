import * as path from 'node:path';

import { execAsync, shellSingleQuote } from '@lumpcode/core';
import type {
    SetupWorkspaceFn,
    TeardownWorkspaceFn,
} from '@lumpcode/core';

import type { Mode } from '../../types/Mode';
import { atDirectory } from '../atDirectory';
import {
    type GitCommonDirLockContext,
    withGitCommonDirLock,
} from '../gitCommonDirLock';
import { lumpWorktreePath } from '../getLumpWorktreePath';

export interface MakeLumpWorkspaceFnsInput {
    /** Execution workspace (absolute): git repo root (source checkout in both modes). */
    executionWorkspacePath: string;
    /** Shared: no git in setup/teardown; workspacePath stays the source checkout. */
    mode?: Mode;
    /**
     * The executor's worktree, already created (detached, locked) at its final path. Setup
     * switches it to the work branch in place; teardown leaves it (the executor removes it).
     * Omitted in dedicated mode (lump-plan): the path the planner fixes for the branch.
     */
    executionWorktreePath?: string;
    /** Runs after the switch, outside the git lock (the executor's second `refreshCommand`). */
    afterExecutionWorktreeSwitch?: () => Promise<void>;
    /**
     * When set, setup/teardown run git under the common-dir lock and return an
     * empty command string for the engine (work already done).
     */
    gitLock?: GitCommonDirLockContext;
}

export interface MakeLumpWorkspaceFnsOutput {
    setupWorkspaceFn: SetupWorkspaceFn;
    teardownWorkspaceFn: TeardownWorkspaceFn;
}

/**
 * Builds the per-lump setup/teardown that the engine runs around a single lump
 * execution. Dedicated: switches the execution worktree (`.lumpcode/worktrees/<branch>/`,
 * created by the executor) to the work branch; teardown leaves it, the executor removes it.
 * Shared: no git, the walk stays on the current named branch at `executionWorkspacePath`.
 *
 * When `gitLock` is provided, git runs inside the fn under that lock and the
 * engine receives an empty command. Otherwise a compound shell string is returned
 * (tests / callers without a lock context).
 */
export function makeLumpWorkspaceFns(input: MakeLumpWorkspaceFnsInput): MakeLumpWorkspaceFnsOutput {
    const {
        executionWorkspacePath,
        gitLock,
        mode,
        executionWorktreePath,
        afterExecutionWorktreeSwitch,
    } = input;
    const resolvedExecutionWorkspace = path.resolve(executionWorkspacePath);

    if (mode === 'shared') {
        return makeSharedInPlaceWorkspaceFns(resolvedExecutionWorkspace);
    }

    // Dedicated: the executor's worktree, or (lump-plan) the path the planner fixes for the
    // branch, so the setup command shown is the one an executor runs.
    return makeExecutionWorktreeWorkspaceFns({
        worktreePathFor: (branchName) =>
            executionWorktreePath !== undefined
                ? path.resolve(executionWorktreePath)
                : lumpWorktreePath({ executionWorkspacePath: resolvedExecutionWorkspace, branchName }),
        gitLock,
        afterSwitch: afterExecutionWorktreeSwitch,
    });
}

function makeSharedInPlaceWorkspaceFns(executionWorkspacePath: string): MakeLumpWorkspaceFnsOutput {
    return {
        setupWorkspaceFn: async () => ({
            command: '',
            workspacePath: executionWorkspacePath,
        }),
        teardownWorkspaceFn: async () => '',
    };
}

async function runGitBodyUnderLock(input: {
    executionWorkspacePath: string;
    gitBody: string;
    gitLock: GitCommonDirLockContext;
}): Promise<void> {
    const { executionWorkspacePath, gitBody, gitLock } = input;
    const command = atDirectory(executionWorkspacePath, gitBody);
    const locked = await withGitCommonDirLock({
        lock: { ...gitLock, gitCwd: executionWorkspacePath },
        fn: async () => execAsync(command, { cwd: executionWorkspacePath }),
    });
    if (!locked.success) {
        throw new Error(typeof locked.data === 'string' ? locked.data : locked.data.message);
    }
    const execResult = locked.data;
    if (!execResult.success) {
        throw new Error(execResult.data.message);
    }
}

function makeExecutionWorktreeWorkspaceFns({
    worktreePathFor,
    gitLock,
    afterSwitch,
}: {
    worktreePathFor: (branchName: string) => string;
    gitLock?: GitCommonDirLockContext;
    afterSwitch?: () => Promise<void>;
}): MakeLumpWorkspaceFnsOutput {
    const setupWorkspaceFn: SetupWorkspaceFn = async ({ baseBranch, branchName }) => {
        const worktreePath = worktreePathFor(branchName);
        const gitBody = `git switch -C ${shellSingleQuote(branchName)} ${shellSingleQuote(`origin/${baseBranch}`)}`;
        if (!gitLock) {
            return { command: atDirectory(worktreePath, gitBody), workspacePath: worktreePath };
        }
        await runGitBodyUnderLock({ executionWorkspacePath: worktreePath, gitBody, gitLock });
        await afterSwitch?.();
        return { command: '', workspacePath: worktreePath };
    };

    return { setupWorkspaceFn, teardownWorkspaceFn: async () => '' };
}
