import * as path from 'node:path';

import {
  type ContextResult,
  execAsync,
  type Failure,
  failure,
  type GitPushFn,
  type Logger,
  runLump,
  shellSingleQuote,
  type Success,
  success,
} from '@lumpcode/core';

import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { claimExecutionWorktreePath } from '../claimExecutionWorktreePath';
import { copyEnvFiles, removeEnvFilesNotIgnored } from '../copyEnvFiles';
import { type ExecutionQueue, openExecutionQueue, parseLumpExecution } from '../executionQueue';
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
import { type ExecutorLeftoversTracker, trackExecutorLeftovers } from '../trackExecutorLeftovers';
import { createWorkerLogLogger } from '../workerLog';
import { type HandoverCandidate, handoverFollowupBestEffort, type HandoverFollowupFn } from './handover';

export type { HandoverFollowupFn, HandoverFollowupInput } from './handover';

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
  /** Eligible runs of a lump with `followup` hand their worktree over; `handedOver: true` keeps it. Default `handoverToFollowup`. */
  handoverFollowup?: HandoverFollowupFn;
};

type ExecutorState = {
  tracker?: ExecutorLeftoversTracker;
  worktreeAdded: boolean;
  executedSha?: string;
  pushedAt?: string;
  handover?: HandoverCandidate;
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
 * planned contexts against remote git status without re-calling `contexts()`, switches to
 * `lump/<lump>/<branchSuffix>` (second `refreshCommand`), runs the workflow and pushes. On every
 * exit path it removes its worktree and local branch before it completes its queue file, unless
 * an eligible run of a lump with `followup` handed the worktree over (`handoverFollowup`).
 */
export async function runExecutor(input: RunExecutorInput): Promise<Success<RunExecutorOutput> | Failure<string>> {
  const { lumpExecutionId, globalConfigFolderPath, projectRoot } = input;
  const signal = input.signal ?? new AbortController().signal;
  const localConfigFolderPath = path.join(projectRoot, '.lumpcode');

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
  const parsedExecution = parseLumpExecution(mine.item);
  if (!parsedExecution.success) {
    await queue.complete(lumpExecutionId, { status: 'failed', finishedAt: nowIso(), message: parsedExecution.data });
    return failure(`executor ${lumpExecutionId}: ${parsedExecution.data}`);
  }
  const lumpExecution = parsedExecution.data;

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
  const state: ExecutorState = { worktreeAdded: false };
  let result: LumpExecutionResult;
  let branch: string | undefined;
  let worktreePath: string | undefined;
  let worktreeHandedOver = false;
  try {
    branch = lumpBranchName({ lumpName: lumpExecution.lumpName, branchSuffix: lumpExecution.branchSuffix });
    worktreePath = executionWorktreePath({ projectRoot, branch });
    logger.info(`started: lump ${lumpExecution.lumpName}, contexts ${lumpExecution.contextNames.join(', ')}, branch ${branch}`);
    result = await execute({ input, lumpExecution, resolved, queue, owner, logger, branch, worktreePath, gitLock, signal, state });
    worktreeHandedOver = await handoverFollowupBestEffort({
      handoverFollowup: input.handoverFollowup,
      candidate: state.handover,
      signal,
      fields: { lumpExecution, resolved, branch, worktreePath, executedSha: state.executedSha ?? '', logger, globalConfigFolderPath, projectRoot },
    });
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

  await cleanupExecutionWorktreeBestEffort({
    state,
    worktreeHandedOver,
    projectRoot,
    worktreePath,
    gitLock,
    lumpExecutionId,
    branch,
    logger,
  });
  await queue.complete(lumpExecutionId, result);
  logger.info(`finished: ${result.status}${result.message ? ` (${result.message})` : ''}`);
  return success({ lumpExecution, result });
}

async function cleanupExecutionWorktreeBestEffort(input: {
  state: ExecutorState;
  worktreeHandedOver: boolean;
  projectRoot: string;
  worktreePath: string | undefined;
  gitLock: GitCommonDirLockContext;
  lumpExecutionId: string;
  branch: string | undefined;
  logger: Logger;
}): Promise<void> {
  const { state, worktreeHandedOver, projectRoot, worktreePath, gitLock, lumpExecutionId, branch, logger } = input;
  try {
    await state.tracker?.flush();
    state.tracker?.dispose();
    if (state.worktreeAdded && !worktreeHandedOver && worktreePath !== undefined) {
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
  state: ExecutorState;
}): Promise<LumpExecutionResult> {
  const { input, lumpExecution, resolved, queue, owner, logger, branch, worktreePath, gitLock, signal, state } = ctx;
  const { projectRoot, globalConfigFolderPath } = input;
  const checkAbort = () => {
    if (signal.aborted) throw new StepFailure('cancelled', 'cancelled before push');
  };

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

  const copied = await copyEnvFiles({ sourceRoot: projectRoot, targetRoot: worktreePath, patterns: resolved.envFiles ?? [], logger });
  if (!copied.success) throw new StepFailure('failed', copied.data);
  const refresh = async () => {
    if (!resolved.refreshCommand) return;
    const ran = await runRefreshCommand({ cwd: worktreePath, command: resolved.refreshCommand, projectRoot, logger, signal });
    if (!ran.success) throw new StepFailure(signal.aborted ? 'cancelled' : 'failed', `refreshCommand failed: ${ran.data}`);
  };
  await refresh();
  checkAbort();

  const worktreeConfigFolder = path.join(worktreePath, '.lumpcode');
  const jsConfigResult = await getJsConfigFromLumpName({ lumpName: lumpExecution.lumpName, localConfigFolderPath: worktreeConfigFolder });
  if (!jsConfigResult.success) throw new StepFailure('failed', jsConfigResult.data);
  const jsConfig = applyLumpConfigDefaults({ jsConfig: jsConfigResult.data, resolved });

  const transcript = jsConfig.writeTranscripts === false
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
    resolvedBaseBranch: lumpExecution.baseBranch,
    executionWorkspacePath: worktreePath,
    trigger: lumpExecution.trigger,
    branchSuffix: lumpExecution.branchSuffix,
    executionWorktreePath: worktreePath,
    mainWorktreePath: projectRoot,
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
    reservedContexts: lumpExecution.contexts,
    refreshRemoteTrackingRefsFn: async () => success(undefined),
    ...(gitPushFn ? { gitPushFn } : {}),
    getKeepHistoryFilePathFn: jsConfig.keepHistory
      ? (context) => lumpHistoryFilePath({ projectRoot, lumpName: lumpExecution.lumpName, contextName: context.name })
      : () => undefined,
    signal,
  });
  if (!runResult.success) throw new StepFailure('failed', runResult.data.message);

  const { contextResults = [], droppedContexts = [], contextNames, finishResult } = runResult.data.result;
  const hasFollowup = typeof (jsConfig as { followup?: unknown }).followup === 'function';
  state.handover = { hasFollowup, contextResults, ...(jsConfig.lumpVariables ? { lumpVariables: jsConfig.lumpVariables } : {}), ...(finishResult !== undefined ? { finishResult } : {}) };
  const base = { finishedAt: nowIso(), executedSha: sha, branch, droppedContexts, ranContexts: contextNames };
  if (contextNames.length === 0) {
    return { ...base, status: 'nothingToDo', message: 'no reserved context can still run' };
  }
  const pushed = contextResults.some((contextResult: ContextResult) => contextResult.outcome === 'pushed');
  if (signal.aborted) {
    return { ...base, status: pushed || state.pushedAt ? 'cancelledAfterPush' : 'cancelled', ...(state.pushedAt ? { pushedAt: state.pushedAt } : {}) };
  }
  if (pushed) return { ...base, status: 'pushed', pushedAt: state.pushedAt ?? nowIso() };
  const messages = contextResults.map((contextResult) => contextResult.result.message).filter(Boolean);
  return { ...base, status: 'nothingToDo', message: messages.join('; ') || 'every context returned push: false' };
}
