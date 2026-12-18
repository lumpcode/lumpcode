import { execSync } from 'node:child_process';

import type { BranchFn, Logger, WorkflowFn } from '../../../types';
import { success } from '../../../utils';
import type { RunContextListParams } from '../main';

export const stubBranchFn: BranchFn = async () => 'lump/test/ctx';
export const stubGitAddCommit = () => success('echo git-add-commit');
export const stubGitPush = () => success('echo git-push');
/** push-per-context: the discard core runs for a `push: false` context (no-op here). */
export const stubGitDiscard = () => success(undefined);
export const stubGitCommitMessage = () => 'LUMP:ctx';

export function initTestGitRepo(projectRoot: string) {
    execSync(
        'git init && git config user.email "test@test.com" && git config user.name "Test" && git commit --allow-empty -m "init"',
        { cwd: projectRoot, stdio: 'pipe' },
    );
}

/** Runs one shell call per command, in order. */
export function shellWorkflow(...commands: string[]): WorkflowFn {
    return async ({ shell }) => {
        for (const command of commands) {
            await shell(command);
        }
    };
}

/** Params for one `ctx` context in `projectRoot`, with stub git and workspace fns. */
export function contextListParams(
    projectRoot: string,
    overrides: Partial<RunContextListParams> = {},
): RunContextListParams {
    return {
        baseBranch: 'main',
        branchFn: stubBranchFn,
        lumpVariables: {},
        contextList: [{ name: 'ctx', variables: {} }],
        gitAddCommitFn: stubGitAddCommit,
        gitPushFn: stubGitPush,
        gitCommitMessageFn: stubGitCommitMessage,
        projectRoot,
        workflow: shellWorkflow('echo ok'),
        setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
        teardownWorkspaceFn: async () => '',
        getKeepHistoryFilePathFn: () => undefined,
        ...overrides,
    };
}

export const throwingWorkflow: WorkflowFn = async () => {
    throw new Error('workflow boom');
};

export function recordingGitFns(events: string[]) {
    return {
        gitAddCommitFn: () => {
            events.push('gitAddCommit');
            return success('echo git-add-commit');
        },
        gitPushFn: () => {
            events.push('gitPush');
            return success('echo git-push');
        },
        gitDiscardFn: () => {
            events.push('gitDiscard');
            return success(undefined);
        },
    };
}

export function recordingWorkspaceTeardownAndGit(events: string[]) {
    return {
        ...recordingGitFns(events),
        teardownWorkspaceFn: async () => {
            events.push('teardownWorkspaceFn');
            return '';
        },
    };
}

export function capturingLogger(errorCalls: string[]): Logger {
    const logger: Logger = {
        error: (message: string) => {
            errorCalls.push(message);
        },
        warn: () => {},
        info: () => {},
        verbose: () => {},
        child: () => logger,
    };
    return logger;
}
