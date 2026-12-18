import * as path from 'node:path';

import {
    execAsync,
    failure,
    runLump,
    shellSingleQuote,
    success,
    type ContextResult,
    type Failure,
    type GitPushFn,
    type Logger,
    type Success,
} from '@lumpcode/core';

import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { claimExecutionWorktreePath } from '../claimExecutionWorktreePath';
import { copyEnvFiles, removeEnvFilesNotIgnored } from '../copyEnvFiles';
import { openExecutionQueue, type ExecutionQueue } from '../executionQueue';
import { addLockedExecutionWorktree, executionWorktreePath, removeExecutionWorktree } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { lumpBranchName } from '../lumpBranchName';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { prepareLumpTranscriptFile } from '../lumpTranscriptFilePath';
import { readOwnStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { runRefreshCommand } from '../runRefreshCommand';
import { trackExecutorLeftovers, type ExecutorLeftoversTracker } from '../trackExecutorLeftovers';
import { createWorkerLogLogger } from '../workerLog';

export type RunExecutorInput = {
    lumpExecutionId: string;
    /** `true`: claim the `queued/` file (dispatcher). `false`: already claimed by `enqueueClaimed` (`lumpcode run`). */
    claim: boolean;
    globalConfigFolderPath: string;
    /** The main worktree. */
    projectRoot: string;
    /** Operational lines; omitted: `worker.log` with the prefix `executor <lumpExecutionId>`. */
    logger?: Logger;
    /** Aborting cancels the run: in-flight calls are killed, the worktree removed, the file completed. */
    signal?: AbortSignal;
    /** Live agent output, besides the transcript file (`lumpcode run` prints it). */
    liveStepWrite?: (text: string) => void;
    verbose?: boolean;
};

export type RunExecutorOutput = { lumpExecution: LumpExecution; result: LumpExecutionResult };

class StepFailure extends Error {
    constructor(readonly status: LumpExecutionResult['status'], message: string) {
        super(message);
    }
}

function nowIso(): string {
    return new Date().toISOString();
}

/**
 * One LumpExecution, from claim to push, in this process (decision 5b). Claims its file (a
 * failed claim returns at once, without touching git), refreshes the remote-tracking refs,
 * claims its worktree path and creates the worktree locked in one call at the latest discovery
 * sha, copies `envFiles`, runs `refreshCommand`, loads the config there and revalidates the
 * reserved contexts (before the switch), switches to `lump/<lump>/<branchSuffix>` (second
 * `refreshCommand`), runs the workflow and pushes. On every exit path it removes its worktree
 * and local branch before it completes its queue file.
 */
export async function runExecutor(input: RunExecutorInput): Promise<Success<RunExecutorOutput> | Failure<string>> {
    const { lumpExecutionId, globalConfigFolderPath, projectRoot } = input;
    const signal = input.signal ?? new AbortController().signal;
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');

    // project.json as committed on origin/<primary>: the branch the main worktree holds never changes it.
    const configResult = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
    if (!configResult.success) return failure(`executor ${lumpExecutionId}: ${configResult.data}`);
    const resolved = configResult.data;
    const { projectName } = resolved;
    const queue = openExecutionQueue({ globalConfigFolderPath, projectName });
    const owner: ProcessOwner = { pid: process.pid, startId: await readOwnStartId() };

    if (input.claim && !(await queue.claim(lumpExecutionId, owner))) {
        return failure(`executor ${lumpExecutionId}: claim failed (taken or cancelled)`);
    }
    const mine = (await queue.list('running')).find(
        (entry) => entry.item.id === lumpExecutionId && entry.owner?.pid === owner.pid && entry.owner.startId === owner.startId,
    );
    if (!mine) return failure(`executor ${lumpExecutionId}: no running/ file owned by this process`);
    const { leftovers: _leftovers, result: _result, ...lumpExecution } = mine.item;

    const logger = input.logger ?? createWorkerLogLogger({
        globalConfigFolderPath,
        projectName,
        process: `executor ${lumpExecutionId}`,
        verbose: input.verbose ?? resolved.verbose ?? false,
    });
    const gitLock: GitCommonDirLockContext = {
        globalConfigFolderPath,
        gitCwd: projectRoot,
        lumpName: lumpExecution.lumpName,
        lockMode: 'wait',
        projectName,
        logger,
    };
    const state: { tracker?: ExecutorLeftoversTracker; worktreeAdded: boolean; executedSha?: string; pushedAt?: string } = {
        worktreeAdded: false,
    };
    let result: LumpExecutionResult;
    // Computed inside the try: a bad branch suffix must still complete the running/ file.
    let branch: string | undefined;
    let worktreePath: string | undefined;
    try {
        branch = lumpBranchName({ lumpName: lumpExecution.lumpName, branchSuffix: lumpExecution.branchSuffix });
        worktreePath = executionWorktreePath({ projectRoot, branch });
        logger.info(`started: lump ${lumpExecution.lumpName}, contexts ${lumpExecution.contextNames.join(', ')}, branch ${branch}`);
        result = await execute({ input, lumpExecution, resolved, queue, owner, logger, branch, worktreePath, gitLock, signal, state });
    } catch (error) {
        const status = error instanceof StepFailure ? error.status : 'failed';
        const message = error instanceof Error ? error.message : String(error);
        result = {
            status: signal.aborted && status === 'failed' ? (state.pushedAt ? 'cancelledAfterPush' : 'cancelled') : status,
            finishedAt: nowIso(),
            ...(branch ? { branch } : {}),
            message,
            ...(state.executedSha ? { executedSha: state.executedSha } : {}),
            ...(state.pushedAt ? { pushedAt: state.pushedAt } : {}),
        };
    }

    // Cleanup before complete, on every path: a replanned context never finds the path held.
    // A cleanup error is logged, never thrown, so the running/ file is always completed.
    try {
        await state.tracker?.flush();
        state.tracker?.dispose();
        if (state.worktreeAdded && worktreePath !== undefined) {
            const removed = await removeExecutionWorktree({
                projectRoot,
                worktreePath,
                gitLock,
                expectedLumpExecutionId: lumpExecutionId,
                ...(branch ? { branch } : {}),
            });
            if (!removed.success) logger.error(`worktree ${worktreePath} not removed: ${removed.data}`);
        }
    } catch (error) {
        logger.error(`cleanup of ${worktreePath ?? lumpExecutionId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await queue.complete(lumpExecutionId, result);
    logger.info(`finished: ${result.status}${result.message ? ` (${result.message})` : ''}`);
    return success({ lumpExecution, result });
}

async function execute(ctx: {
    input: RunExecutorInput;
    lumpExecution: LumpExecution;
    resolved: ResolvedProjectLocalConfig;
    queue: ExecutionQueue;
    owner: ProcessOwner;
    logger: Logger;
    branch: string;
    worktreePath: string;
    gitLock: GitCommonDirLockContext;
    signal: AbortSignal;
    state: { tracker?: ExecutorLeftoversTracker; worktreeAdded: boolean; executedSha?: string; pushedAt?: string };
}): Promise<LumpExecutionResult> {
    const { input, lumpExecution, resolved, queue, owner, logger, branch, worktreePath, gitLock, signal, state } = ctx;
    const { projectRoot, globalConfigFolderPath } = input;
    const checkAbort = () => {
        if (signal.aborted) throw new StepFailure('cancelled', 'cancelled before push');
    };

    // Step 1: refs, path, locked worktree at the latest discovery sha.
    const refreshed = await refreshRemoteTrackingRefs({ projectRoot, gitLock });
    if (!refreshed.success) throw new StepFailure('failed', `cannot read the remote state: ${refreshed.data}`);
    const shaResult = await execAsync(`git rev-parse --verify ${shellSingleQuote(`refs/remotes/origin/${lumpExecution.discoveryBranch}^{commit}`)}`, { cwd: projectRoot });
    if (!shaResult.success) throw new StepFailure('failed', `cannot read the remote state: origin/${lumpExecution.discoveryBranch} not found`);
    const sha = shaResult.data.stdout.trim();
    state.executedSha = sha;
    checkAbort();

    const claimed = await claimExecutionWorktreePath({ projectRoot, worktreePath, queue, gitLock, logger });
    if (!claimed.success) throw new StepFailure('failed', `worktree busy: ${claimed.data}`);
    if (claimed.data.status === 'busy') throw new StepFailure('failed', claimed.data.message);

    state.tracker = trackExecutorLeftovers({ queue, lumpExecution, owner, worktreePath, logger });
    // The running/ file names the worktree before it exists, so a kill -9 right after add leaves it findable.
    await state.tracker.flush();
    const added = await addLockedExecutionWorktree({
        projectRoot,
        worktreePath,
        sha,
        reason: { pid: owner.pid, startId: owner.startId, lumpExecutionId: lumpExecution.id },
        gitLock,
    });
    state.worktreeAdded = true;
    if (!added.success) throw new StepFailure('failed', `worktree busy: ${added.data}`);
    logger.info(`worktree ${worktreePath} at ${sha}`);
    checkAbort();

    // Step 2: envFiles, refreshCommand.
    const copied = await copyEnvFiles({ sourceRoot: projectRoot, targetRoot: worktreePath, patterns: resolved.envFiles ?? [], logger });
    if (!copied.success) throw new StepFailure('failed', copied.data);
    const refresh = async () => {
        if (!resolved.refreshCommand) return;
        const ran = await runRefreshCommand({ cwd: worktreePath, command: resolved.refreshCommand, projectRoot, logger, signal });
        if (!ran.success) throw new StepFailure(signal.aborted ? 'cancelled' : 'failed', `refreshCommand failed: ${ran.data}`);
    };
    await refresh();
    checkAbort();

    // Steps 3 and 4: config and contexts loaded here, before the switch; runLump validates.
    const worktreeConfigFolder = path.join(worktreePath, '.lumpcode');
    const jsConfigResult = await getJsConfigFromLumpName({ lumpName: lumpExecution.lumpName, localConfigFolderPath: worktreeConfigFolder });
    if (!jsConfigResult.success) throw new StepFailure('failed', jsConfigResult.data);
    const jsConfig = applyLumpConfigDefaults({ jsConfig: jsConfigResult.data, resolved });

    const transcript = resolved.writeTranscripts === false
        ? undefined
        : await prepareLumpTranscriptFile({
            projectRoot,
            lumpName: lumpExecution.lumpName,
            discoveryBranch: lumpExecution.discoveryBranch,
            lumpExecutionId: lumpExecution.id,
        });
    if (transcript && !transcript.success) logger.warn(`no transcript: ${transcript.data}`);
    const transcriptWrite = transcript?.success ? transcript.data.write : undefined;
    const liveStepWrite = transcriptWrite || input.liveStepWrite
        ? (text: string) => {
            transcriptWrite?.(text);
            input.liveStepWrite?.(text);
        }
        : undefined;

    const runInputResult = await jsConfigToRunLumpInput({
        config: jsConfig,
        lumpName: lumpExecution.lumpName,
        localConfigFolderPath: worktreeConfigFolder,
        globalConfigFolderPath,
        projectBaseBranch: lumpExecution.baseBranch,
        executionWorkspacePath: worktreePath,
        trigger: lumpExecution.trigger,
        branchSuffix: lumpExecution.branchSuffix,
        executionWorktreePath: worktreePath,
        mainWorktreePath: projectRoot,
        // Step 5, after the switch, outside the git lock: drop env files the base branch does
        // not ignore, then the second refreshCommand.
        afterExecutionWorktreeSwitch: async () => {
            const dropped = await removeEnvFilesNotIgnored({ targetRoot: worktreePath, files: copied.data, logger });
            if (!dropped.success) throw new StepFailure('failed', dropped.data);
            await refresh();
        },
        localConfig: resolved,
        effectiveDiscoveryBranch: lumpExecution.discoveryBranch,
        gitLock,
        logger,
        ...(liveStepWrite ? { liveStepWrite } : {}),
    });
    if (!runInputResult.success) throw new StepFailure('failed', runInputResult.data);
    const runInput = runInputResult.data;
    const gitPushFn: GitPushFn | undefined = runInput.gitPushFn
        ? async (pushInput) => {
            const pushed = await runInput.gitPushFn!(pushInput);
            if (pushed.success) state.pushedAt = nowIso();
            return pushed;
        }
        : undefined;
    checkAbort();

    const runResult = await runLump({
        ...runInput,
        baseBranch: lumpExecution.baseBranch,
        contextNames: lumpExecution.contextNames,
        // Refreshed at step 1: statuses read the local tracking refs, a push that just landed counts.
        refreshRemoteTrackingRefsFn: async () => success(undefined),
        ...(gitPushFn ? { gitPushFn } : {}),
        getKeepHistoryFilePathFn: jsConfig.keepHistory
            ? (context) => lumpHistoryFilePath({ projectRoot, lumpName: lumpExecution.lumpName, contextName: context.name })
            : () => undefined,
        signal,
    });
    if (!runResult.success) throw new StepFailure('failed', runResult.data.message);

    const { contextResults = [], droppedContexts = [], contextNames } = runResult.data.result;
    const base = {
        finishedAt: nowIso(),
        executedSha: sha,
        branch,
        droppedContexts,
        ranContexts: contextNames,
    };
    if (contextNames.length === 0) {
        return { ...base, status: 'nothingToDo', message: 'no reserved context can still run' };
    }
    const pushed = contextResults.some((contextResult: ContextResult) => contextResult.outcome === 'pushed');
    if (signal.aborted) {
        return { ...base, status: pushed || state.pushedAt ? 'cancelledAfterPush' : 'cancelled', ...(state.pushedAt ? { pushedAt: state.pushedAt } : {}) };
    }
    if (pushed) return { ...base, status: 'pushed', pushedAt: state.pushedAt ?? nowIso() };
    const messages = contextResults.map((contextResult) => contextResult.result.message).filter(Boolean);
    // Every context returned push: false: ran without error, nothing to publish.
    return { ...base, status: 'nothingToDo', message: messages.join('; ') || 'every context returned push: false' };
}
