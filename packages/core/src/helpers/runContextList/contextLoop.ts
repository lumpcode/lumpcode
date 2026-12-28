import type {
  BranchName,
  Context,
  ContextList,
  Failure,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  JsonObject,
  Logger,
  LumpVariables,
  RunLumpFailureData,
} from '../../types';
import type { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import type { GitDiscardFn } from '../../types/GitDiscardFn';
import {
  abortedContextOutcome,
  abortedFailure,
  type ContextWorkflowInput,
  runContextWorkflow,
} from './contextWorkflow';
import {
  commitContextChanges,
  discardContextChanges,
  pushBranchChanges,
  readWorkspaceHeadSha,
} from './gitHooks';

type RunFailure = Failure<RunLumpFailureData> | undefined;

export type ContextLoopInput<V extends LumpVariables, RV extends JsonObject> = {
  contextList: ContextList;
  /** Shared with the git and workspace hooks; each context's result is appended to `contextResults`. */
  fnsInput: GitAndWorkspaceFnsInput;
  workflowInput: Omit<ContextWorkflowInput<V, RV>, 'context'>;
  gitAddCommitFn: GitAddCommitFn;
  gitCommitMessageFn: GitCommitMessageFn<V>;
  gitDiscardFn: GitDiscardFn;
  gitPushFn: GitPushFn;
  baseBranch: BranchName;
  branchName: BranchName;
};

export type ContextLoopOutcome = {
  runFailure: RunFailure;
  branchPushed: boolean;
};

/** Runs every context in order, then pushes the work branch once if any context asked to push. */
export async function runContextsAndPush<V extends LumpVariables, RV extends JsonObject>(
  input: ContextLoopInput<V, RV>,
): Promise<ContextLoopOutcome> {
  const runFailure = await runContexts(input);
  const anyPushed = input.fnsInput.contextResults.some((entry) => entry.outcome === 'pushed');
  if (runFailure || !anyPushed) return { runFailure, branchPushed: false };

  const { logger, workspacePath } = input.workflowInput;
  const pushFailure = await pushBranchChanges({
    gitPushFn: input.gitPushFn,
    fnsInput: input.fnsInput,
    branchName: input.branchName,
    workspacePath,
    logger,
  });
  return { runFailure: pushFailure, branchPushed: !pushFailure };
}

async function runContexts<V extends LumpVariables, RV extends JsonObject>(
  input: ContextLoopInput<V, RV>,
): Promise<RunFailure> {
  const { contextList, workflowInput } = input;
  for (const [index, context] of contextList.entries()) {
    if (workflowInput.signal?.aborted) return abortedFailure();
    logContextStart({ logger: workflowInput.logger, context, index, total: contextList.length });
    const contextFailure = await runOneContext(input, context);
    if (contextFailure) return contextFailure;
  }
  return undefined;
}

function logContextStart({ logger, context, index, total }: {
  logger: Logger;
  context: Context;
  index: number;
  total: number;
}): void {
  logger.info(
    total > 1
      ? `Running context "${context.name}" (${index + 1}/${total})`
      : `Running context "${context.name}"`,
  );
}

/** Runs one context's workflow, records its result, then commits or discards its changes. */
async function runOneContext<V extends LumpVariables, RV extends JsonObject>(
  input: ContextLoopInput<V, RV>,
  context: Context,
): Promise<RunFailure> {
  const { fnsInput, workflowInput } = input;
  const { signal, workspacePath, lumpVariables, logger } = workflowInput;

  const headShaBeforeContext = signal?.aborted
    ? undefined
    : await readWorkspaceHeadSha(workspacePath);
  const outcome = signal?.aborted
    ? abortedContextOutcome<RV>()
    : await runContextWorkflow({ ...workflowInput, context });

  fnsInput.contextResults.push({ context, ...outcome.record });
  if (outcome.failure) return outcome.failure;

  if (outcome.record.outcome === 'notPushed') {
    return discardContextChanges({
      gitDiscardFn: input.gitDiscardFn,
      fnsInput,
      context,
      headShaBeforeContext,
      workspacePath,
      logger,
    });
  }

  return commitContextChanges({
    gitAddCommitFn: input.gitAddCommitFn,
    gitCommitMessageFn: input.gitCommitMessageFn,
    fnsInput,
    context,
    lumpVariables,
    baseBranch: input.baseBranch,
    commitMessage: outcome.record.result.commitMessage,
    workspacePath,
    logger,
  });
}
