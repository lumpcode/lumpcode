import * as path from 'node:path';

import { execAsync, type GitPushFn, type Logger, runLump, type RunLumpOutput, shellSingleQuote, success } from '@lumpcode/core';

import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { claimExecutionWorktreePath } from '../claimExecutionWorktreePath';
import { copyEnvFiles, removeEnvFilesNotIgnored } from '../copyEnvFiles';
import type { ExecutionQueue } from '../executionQueue';
import { addLockedExecutionWorktree } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { prepareLumpTranscriptFile } from '../lumpTranscriptFilePath';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { runRefreshCommand } from '../runRefreshCommand';
import { type ExecutorLeftoversTracker, trackExecutorLeftovers } from '../trackExecutorLeftovers';
import type { HandoverCandidate } from './handover';

/** What `execute` leaves behind for the error result, the cleanup and the handover, even when it throws. */
export type ExecutorState = {
  tracker?: ExecutorLeftoversTracker;
  worktreeAdded: boolean;
  executedSha?: string;
  pushedAt?: string;
  handover?: HandoverCandidate;
};

type ExecuteContext = {
  projectRoot: string;
  globalConfigFolderPath: string;
  liveStepWrite?: (text: string) => void;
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
};

/** A step that ends the run with `status`; any other thrown error ends it `failed`. */
export class StepFailure extends Error {
  constructor(readonly status: LumpExecutionResult['status'], message: string) {
    super(message);
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new StepFailure('cancelled', 'cancelled before push');
}

/** The run's steps from the remote-tracking refs to the `runLump` result; a failed step throws `StepFailure`. */
export async function execute(ctx: ExecuteContext): Promise<LumpExecutionResult> {
  const { projectRoot, lumpExecution, resolved, logger, worktreePath, signal, state } = ctx;
  const sha = await resolveDiscoverySha(ctx);
  state.executedSha = sha;
  checkAbort(signal);

  await addWorktree(ctx, sha);
  checkAbort(signal);

  const copied = await copyEnvFiles({ sourceRoot: projectRoot, targetRoot: worktreePath, patterns: resolved.envFiles ?? [], logger });
  if (!copied.success) throw new StepFailure('failed', copied.data);
  await refresh(ctx);
  checkAbort(signal);

  const worktreeConfigFolder = path.join(worktreePath, '.lumpcode');
  const jsConfigResult = await getJsConfigFromLumpName({ lumpName: lumpExecution.lumpName, localConfigFolderPath: worktreeConfigFolder });
  if (!jsConfigResult.success) throw new StepFailure('failed', jsConfigResult.data);
  const jsConfig = applyLumpConfigDefaults({ jsConfig: jsConfigResult.data, resolved });
  const liveStepWrite = await transcriptAndLiveWrite(ctx, jsConfig.writeTranscripts !== false);

  const runInputResult = await jsConfigToRunLumpInput({
    config: jsConfig,
    lumpName: lumpExecution.lumpName,
    localConfigFolderPath: worktreeConfigFolder,
    globalConfigFolderPath: ctx.globalConfigFolderPath,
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
      await refresh(ctx);
    },
    localConfig: resolved,
    effectiveDiscoveryBranch: lumpExecution.discoveryBranch,
    gitLock: ctx.gitLock,
    logger,
    ...(liveStepWrite ? { liveStepWrite } : {}),
  });
  if (!runInputResult.success) throw new StepFailure('failed', runInputResult.data);
  const runInput = runInputResult.data;
  checkAbort(signal);

  const runResult = await runLump({
    ...runInput,
    reservedContexts: lumpExecution.contexts,
    refreshRemoteTrackingRefsFn: async () => success(undefined),
    ...(runInput.gitPushFn ? { gitPushFn: recordPushTime(runInput.gitPushFn, state) } : {}),
    getKeepHistoryFilePathFn: jsConfig.keepHistory
      ? (context) => lumpHistoryFilePath({ projectRoot, lumpName: lumpExecution.lumpName, contextName: context.name })
      : () => undefined,
    signal,
  });
  if (!runResult.success) throw new StepFailure('failed', runResult.data.message);

  const { contextResults = [], finishResult } = runResult.data.result;
  const hasFollowup = typeof (jsConfig as { followup?: unknown }).followup === 'function';
  state.handover = { hasFollowup, contextResults, ...(jsConfig.lumpVariables ? { lumpVariables: jsConfig.lumpVariables } : {}), ...(finishResult !== undefined ? { finishResult } : {}) };
  return lumpExecutionResult({ ...ctx, sha, output: runResult.data.result });
}

async function resolveDiscoverySha({ projectRoot, gitLock, lumpExecution }: ExecuteContext): Promise<string> {
  const refreshed = await refreshRemoteTrackingRefs({ projectRoot, gitLock });
  if (!refreshed.success) throw new StepFailure('failed', `cannot read the remote state: ${refreshed.data}`);
  const ref = `refs/remotes/origin/${lumpExecution.discoveryBranch}^{commit}`;
  const shaResult = await execAsync(`git rev-parse --verify ${shellSingleQuote(ref)}`, { cwd: projectRoot });
  if (!shaResult.success) throw new StepFailure('failed', `cannot read the remote state: origin/${lumpExecution.discoveryBranch} not found`);
  return shaResult.data.stdout.trim();
}

async function addWorktree(ctx: ExecuteContext, sha: string): Promise<void> {
  const { projectRoot, worktreePath, queue, gitLock, logger, owner, lumpExecution, state } = ctx;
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
}

/** Runs `refreshCommand` in the worktree, if any: once after the env files are copied, again after the branch switch. */
async function refresh({ resolved, worktreePath, projectRoot, logger, signal }: ExecuteContext): Promise<void> {
  if (!resolved.refreshCommand) return;
  const ran = await runRefreshCommand({ cwd: worktreePath, command: resolved.refreshCommand, projectRoot, logger, signal });
  if (!ran.success) throw new StepFailure(signal.aborted ? 'cancelled' : 'failed', `refreshCommand failed: ${ran.data}`);
}

/** Agent output to the transcript file (unless `writeTranscripts: false`) and to `liveStepWrite`; `undefined` when neither applies. */
async function transcriptAndLiveWrite(ctx: ExecuteContext, writeTranscript: boolean): Promise<((text: string) => void) | undefined> {
  const { projectRoot, lumpExecution, logger, liveStepWrite } = ctx;
  const transcript = writeTranscript
    ? await prepareLumpTranscriptFile({
        projectRoot,
        lumpName: lumpExecution.lumpName,
        discoveryBranch: lumpExecution.discoveryBranch,
        lumpExecutionId: lumpExecution.id,
      })
    : undefined;
  if (transcript && !transcript.success) logger.warn(`no transcript: ${transcript.data}`);
  const transcriptWrite = transcript?.success ? transcript.data.write : undefined;
  if (!transcriptWrite && !liveStepWrite) return undefined;
  return (text: string) => {
    transcriptWrite?.(text);
    liveStepWrite?.(text);
  };
}

function recordPushTime(gitPushFn: GitPushFn, state: ExecutorState): GitPushFn {
  return async (pushInput) => {
    const pushed = await gitPushFn(pushInput);
    if (pushed.success) state.pushedAt = nowIso();
    return pushed;
  };
}

function lumpExecutionResult(input: ExecuteContext & { sha: string; output: RunLumpOutput['result'] }): LumpExecutionResult {
  const { signal, state, branch, sha, output } = input;
  const { contextResults = [], droppedContexts = [], contextNames } = output;
  const base = { finishedAt: nowIso(), executedSha: sha, branch, droppedContexts, ranContexts: contextNames };
  if (contextNames.length === 0) return { ...base, status: 'nothingToDo', message: 'no reserved context can still run' };
  const pushed = contextResults.some((contextResult) => contextResult.outcome === 'pushed');
  if (signal.aborted) {
    return { ...base, status: pushed || state.pushedAt ? 'cancelledAfterPush' : 'cancelled', ...(state.pushedAt ? { pushedAt: state.pushedAt } : {}) };
  }
  if (pushed) return { ...base, status: 'pushed', pushedAt: state.pushedAt ?? nowIso() };
  const messages = contextResults.map((contextResult) => contextResult.result.message).filter(Boolean);
  return { ...base, status: 'nothingToDo', message: messages.join('; ') || 'every context returned push: false' };
}
