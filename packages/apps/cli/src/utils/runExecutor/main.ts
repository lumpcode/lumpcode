import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import { type ExecutionQueue, openExecutionQueue, parseLumpExecution } from '../executionQueue';
import { executionWorktreePath, removeExecutionWorktree } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { lumpBranchName } from '../lumpBranchName';
import { readOwnStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { createWorkerLogLogger } from '../workerLog';
import { execute, type ExecutorState, nowIso, StepFailure } from './execute';
import { handoverFollowupBestEffort, type HandoverFollowupFn } from './handover';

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

export type RunExecutorOutput = { lumpExecution: LumpExecution; result: LumpExecutionResult };

/**
 * One LumpExecution, from claim to push, in this process. Claims its file (a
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

  const configResult = await readProjectLocalConfig({ localConfigFolderPath: path.join(projectRoot, '.lumpcode'), projectJsonSource: 'originPrimary' });
  if (!configResult.success) return failure(`executor ${lumpExecutionId}: ${configResult.data}`);
  const resolved = configResult.data;
  const { projectName } = resolved;
  const queue = openExecutionQueue({ globalConfigFolderPath, projectName });
  const owner: ProcessOwner = { pid: process.pid, startId: await readOwnStartId() };
  const claimed = await claimOwnLumpExecution({ queue, lumpExecutionId, claim: input.claim, owner });
  if (!claimed.success) return failure(`executor ${lumpExecutionId}: ${claimed.data}`);
  const lumpExecution = claimed.data;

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
  const branch = lumpBranchName({ lumpName: lumpExecution.lumpName, branchSuffix: lumpExecution.branchSuffix, branchPrefix: resolved.branchPrefix });
  let result: LumpExecutionResult;
  let worktreePath: string | undefined;
  let worktreeHandedOver = false;
  try {
    worktreePath = executionWorktreePath({ projectRoot, branch });
    logger.info(`started: lump ${lumpExecution.lumpName}, contexts ${lumpExecution.contextNames.join(', ')}, branch ${branch}`);
    result = await execute({
      projectRoot,
      globalConfigFolderPath,
      ...(input.liveStepWrite ? { liveStepWrite: input.liveStepWrite } : {}),
      lumpExecution,
      resolved,
      queue,
      owner,
      logger,
      branch,
      worktreePath,
      gitLock,
      signal,
      state,
    });
    worktreeHandedOver = await handoverFollowupBestEffort({
      handoverFollowup: input.handoverFollowup,
      candidate: state.handover,
      signal,
      fields: { lumpExecution, resolved, branch, worktreePath, executedSha: state.executedSha ?? '', logger, globalConfigFolderPath, projectRoot },
    });
  } catch (error) {
    result = thrownStepResult({ error, signal, state, branch });
  }

  await cleanupExecutionWorktreeBestEffort({ state, worktreeHandedOver, projectRoot, worktreePath, gitLock, lumpExecutionId, branch, logger });
  await queue.complete(lumpExecutionId, result);
  logger.info(`finished: ${result.status}${result.message ? ` (${result.message})` : ''}`);
  return success({ lumpExecution, result });
}

/** Claims the `queued/` file when asked, then reads back the `running/` one this process owns; an unparseable one is completed `failed`. */
async function claimOwnLumpExecution(input: {
  queue: ExecutionQueue;
  lumpExecutionId: string;
  claim: boolean;
  owner: ProcessOwner;
}): Promise<Success<LumpExecution> | Failure<string>> {
  const { queue, lumpExecutionId, owner } = input;
  if (input.claim && !(await queue.claim(lumpExecutionId, owner))) return failure('claim failed (taken or cancelled)');
  const mine = (await queue.list('running')).find(
    (entry) => entry.item.id === lumpExecutionId && entry.owner?.pid === owner.pid && entry.owner.startId === owner.startId,
  );
  if (!mine) return failure('no running/ file owned by this process');
  const parsed = parseLumpExecution(mine.item);
  if (!parsed.success) await queue.complete(lumpExecutionId, { status: 'failed', finishedAt: nowIso(), message: parsed.data });
  return parsed;
}

/** The result when `execute` or the handover throws: an abort turns a plain failure into a cancellation. */
function thrownStepResult(input: { error: unknown; signal: AbortSignal; state: ExecutorState; branch: string }): LumpExecutionResult {
  const { error, signal, state, branch } = input;
  const status = error instanceof StepFailure ? error.status : 'failed';
  const cancelled = state.pushedAt ? 'cancelledAfterPush' : 'cancelled';
  return {
    status: signal.aborted && status === 'failed' ? cancelled : status,
    finishedAt: nowIso(),
    branch,
    message: error instanceof Error ? error.message : String(error),
    ...(state.executedSha ? { executedSha: state.executedSha } : {}),
    ...(state.pushedAt ? { pushedAt: state.pushedAt } : {}),
  };
}

async function cleanupExecutionWorktreeBestEffort(input: {
  state: ExecutorState;
  worktreeHandedOver: boolean;
  projectRoot: string;
  worktreePath: string | undefined;
  gitLock: GitCommonDirLockContext;
  lumpExecutionId: string;
  branch: string;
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
        branch,
      });
      if (!removed.success) logger.error(`worktree ${worktreePath} not removed: ${removed.data}`);
    }
  } catch (error) {
    logger.error(`cleanup of ${worktreePath ?? lumpExecutionId} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
