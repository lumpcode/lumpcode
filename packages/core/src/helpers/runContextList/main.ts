import type {
  Context,
  ContextList,
  ContextResult,
  Failure,
  FinishContext,
  FinishFn,
  JsonObject,
  JsonValue,
  Logger,
  LumpVariables,
  PrepareFn,
  RunLumpFailureData,
} from '../../types';
import type { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import type { GitDiscardFn } from '../../types/GitDiscardFn';
import type { RunLumpInput } from '../../usages';
import { defaultGitDiscardFn } from '../../usages/runLump/defaultInjectedFns';
import { createConsoleLogger, failure, isBranchName, isProjectRoot, success } from '../../utils';
import { type ContextLoopOutcome, runContextsAndPush } from './contextLoop';
import { setupWorkspace, teardownWorkspace } from './gitHooks';
import { runFinish, runPrepare } from './lifecycleHooks';

export type RunContextListParams<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
  FR extends JsonValue = JsonValue,
> = Required<Pick<
  RunLumpInput<V, RV, CV, P, FR>,
  | 'baseBranch'
  | 'branchFn'
  | 'lumpVariables'
  | 'workflow'
  | 'gitAddCommitFn'
  | 'gitPushFn'
  | 'gitCommitMessageFn'
  | 'projectRoot'
  | 'setupWorkspaceFn'
  | 'teardownWorkspaceFn'
  | 'getKeepHistoryFilePathFn'
>> & {
  contextList: ContextList;
  workflowProjectRoot?: RunLumpInput<V, RV, CV, P, FR>['workflowProjectRoot'];
  prepare?: PrepareFn<V, CV, P>;
  finish?: FinishFn<V, RV, CV, P, FR>;
  /** Workflow deadline per context. Omitted: 2 hours. */
  timeoutMillis?: number;
  /** Deadline for `finish`. Omitted: 5 minutes. */
  finishTimeoutMillis?: number;
  logger?: Logger;
  /** When aborted, in-flight calls are killed and the run stops. */
  signal?: AbortSignal;
  onCommandOutput?: RunLumpInput<V, RV, CV, P, FR>['onCommandOutput'];
  lumpName?: string;
  createAgent?: RunLumpInput<V, RV, CV, P, FR>['createAgent'];
  createGit?: RunLumpInput<V, RV, CV, P, FR>['createGit'];
  validateJsonSchema?: RunLumpInput<V, RV, CV, P, FR>['validateJsonSchema'];
  /** Runs for a `push: false` context, where its commit would. Omitted: `defaultGitDiscardFn`. */
  gitDiscardFn?: GitDiscardFn;
};

export async function runContextList<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
  FR extends JsonValue = JsonValue,
>({
  baseBranch,
  branchFn,
  lumpVariables,
  contextList,
  gitAddCommitFn,
  gitPushFn,
  gitDiscardFn = defaultGitDiscardFn,
  gitCommitMessageFn,
  projectRoot,
  workflowProjectRoot,
  prepare,
  workflow,
  finish,
  timeoutMillis,
  finishTimeoutMillis,
  setupWorkspaceFn,
  teardownWorkspaceFn,
  getKeepHistoryFilePathFn,
  logger: loggerInput,
  signal,
  onCommandOutput,
  lumpName,
  createAgent,
  createGit,
  validateJsonSchema,
}: RunContextListParams<V, RV, CV, P, FR>) {
  const logger = loggerInput ?? createConsoleLogger({});
  const contextNames = contextList.map((context) => context.name);
  logger.verbose(`contextNames ${JSON.stringify(contextNames)}`);

  if (!isProjectRoot(projectRoot)) {
    return failure({ message: `Invalid projectRoot: ${JSON.stringify(projectRoot)}` });
  }
  if (workflowProjectRoot !== undefined && !isProjectRoot(workflowProjectRoot)) {
    return failure({ message: `Invalid workflowProjectRoot: ${JSON.stringify(workflowProjectRoot)}` });
  }
  if (!isBranchName(baseBranch)) {
    return failure({ message: `Invalid baseBranch: ${JSON.stringify(baseBranch)}` });
  }

  const branchName = await branchFn({ contextList, lumpVariables });
  if (!isBranchName(branchName)) {
    return failure({ message: `Invalid branchName returned by branchFn: ${JSON.stringify(branchName)}` });
  }
  logger.verbose(`branchName ${branchName}`);

  const setupFnsInput = {
    baseBranch,
    branchName,
    contextList,
    contextResults: [] as GitAndWorkspaceFnsInput['contextResults'],
  };

  const setupResult = await setupWorkspace({
    setupWorkspaceFn,
    fnsInput: setupFnsInput,
    projectRoot,
    logger,
  });
  if (!setupResult.success) return setupResult;
  const workspacePath = setupResult.data;
  const fnsInput: GitAndWorkspaceFnsInput = { ...setupFnsInput, workspacePath };
  const hookRuntime = {
    lumpVariables,
    projectRoot,
    workflowProjectRoot,
    workspacePath,
    onCommandOutput,
    logger,
    lumpName,
  };

  let runFailure: Failure<RunLumpFailureData> | undefined;
  let finishResult: JsonValue | undefined;

  try {
    const prep = prepare
      ? await runPrepare({
          ...hookRuntime,
          prepare,
          contexts: contextList as unknown as readonly Context<CV>[],
          timeoutMillis,
          signal,
        })
      : { value: undefined };

    if (prep.failure) {
      runFailure = prep.failure;
    } else {
      const prepareResult = prep.value as P;
      let loop: ContextLoopOutcome = { runFailure: undefined, branchPushed: false };
      try {
        loop = await runContextsAndPush<V, RV>({
          contextList,
          fnsInput,
          workflowInput: {
            ...hookRuntime,
            workflow: workflow as RunLumpInput<V, RV>['workflow'],
            timeoutMillis,
            signal,
            createAgent,
            createGit,
            validateJsonSchema,
            workBranch: branchName,
            getKeepHistoryFilePathFn,
            prepareResult,
          },
          gitAddCommitFn,
          gitCommitMessageFn,
          gitDiscardFn,
          gitPushFn,
          baseBranch,
          branchName,
        });
      } finally {
        if (finish) {
          finishResult = await runFinish({
            ...hookRuntime,
            finish,
            branch: loop.branchPushed ? { name: branchName, baseBranch } : undefined,
            contexts: toFinishContexts<CV, RV>(fnsInput.contextResults, loop.branchPushed),
            prepareResult,
            failed: loop.runFailure !== undefined,
            finishTimeoutMillis,
          });
        }
      }
      runFailure = loop.runFailure;
    }
  } finally {
    runFailure = await teardownWorkspace({
      teardownWorkspaceFn,
      fnsInput,
      workspacePath,
      logger,
      existingFailure: runFailure,
    });
  }

  if (runFailure) {
    return failure({ ...runFailure.data, contextResults: fnsInput.contextResults });
  }

  return success({
    branchName,
    contextNames,
    contextResults: fnsInput.contextResults,
    ...(finishResult !== undefined ? { finishResult } : {}),
  });
}

/** A context counts as pushed to `finish` only when the branch push itself succeeded. */
function toFinishContexts<CV extends JsonObject, RV extends JsonObject>(
  contextResults: GitAndWorkspaceFnsInput['contextResults'],
  branchPushed: boolean,
): FinishContext<CV, RV>[] {
  return contextResults.map((entry) => ({
    context: entry.context as unknown as Context<CV>,
    result: entry.result as unknown as ContextResult<RV>['result'],
    pushed: branchPushed && entry.outcome === 'pushed',
  }));
}

export type RunContextListResult = Awaited<ReturnType<typeof runContextList>>;
