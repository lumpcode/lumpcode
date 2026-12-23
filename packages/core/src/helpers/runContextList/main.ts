import type {
  Context,
  ContextList,
  ContextResult,
  Failure,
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
import { ABORT_MESSAGE, abortedFailure, runContextWorkflow } from './contextWorkflow';
import {
  commitContextChanges,
  discardContextChanges,
  pushBranchChanges,
  readWorkspaceHeadSha,
  setupWorkspace,
  teardownWorkspace,
} from './gitHooks';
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
  const injectedGitAndWorkspaceFnsInput: GitAndWorkspaceFnsInput = {
    ...setupFnsInput,
    workspacePath,
  };

  let runFailure: Failure<RunLumpFailureData> | undefined;
  let prepareResult: P = undefined as P;
  let prepared = false;
  let branchPushed = false;
  let finishResult: JsonValue | undefined;

  try {
    if (prepare) {
      const prep = await runPrepare({
        prepare,
        contexts: contextList as unknown as readonly Context<CV>[],
        lumpVariables,
        projectRoot,
        workflowProjectRoot,
        workspacePath,
        timeoutMillis,
        signal,
        onCommandOutput,
        logger,
        lumpName,
      });
      if (prep.failure) {
        runFailure = prep.failure;
      } else {
        prepareResult = prep.value as P;
        prepared = true;
      }
    } else {
      prepared = true;
    }

    if (!runFailure) {
      try {
        for (let i = 0; i < contextList.length; i++) {
          if (signal?.aborted) {
            runFailure = abortedFailure();
            break;
          }

          const context = contextList[i];
          logger.info(
            contextList.length > 1
              ? `Running context "${context.name}" (${i + 1}/${contextList.length})`
              : `Running context "${context.name}"`,
          );

          const headShaBeforeContext = signal?.aborted
            ? undefined
            : await readWorkspaceHeadSha(workspacePath);
          const outcome = signal?.aborted
            ? {
                record: {
                  outcome: 'aborted' as const,
                  result: { succeeded: false, push: false, message: ABORT_MESSAGE },
                },
                failure: abortedFailure(),
              }
            : await runContextWorkflow({
                context,
                lumpVariables,
                projectRoot,
                workflowProjectRoot,
                workspacePath,
                workflow: workflow as RunLumpInput<V, RV>['workflow'],
                timeoutMillis,
                signal,
                onCommandOutput,
                logger,
                createAgent,
                createGit,
                workBranch: branchName,
                lumpName,
                getKeepHistoryFilePathFn,
                prepareResult,
              });

          injectedGitAndWorkspaceFnsInput.contextResults.push({ context, ...outcome.record });

          if (outcome.failure) {
            runFailure = outcome.failure;
            break;
          }

          if (outcome.record.outcome === 'notPushed') {
            runFailure = await discardContextChanges({
              gitDiscardFn,
              fnsInput: injectedGitAndWorkspaceFnsInput,
              context,
              headShaBeforeContext,
              workspacePath,
              logger,
            });
            if (runFailure) break;
            continue;
          }

          runFailure = await commitContextChanges({
            gitAddCommitFn,
            gitCommitMessageFn,
            fnsInput: injectedGitAndWorkspaceFnsInput,
            context,
            lumpVariables,
            baseBranch,
            workspacePath,
            logger,
          });
          if (runFailure) break;
        }

        const anyPushed = injectedGitAndWorkspaceFnsInput.contextResults
          .some((entry) => entry.outcome === 'pushed');
        if (!runFailure && anyPushed) {
          runFailure = await pushBranchChanges({
            gitPushFn,
            fnsInput: injectedGitAndWorkspaceFnsInput,
            branchName,
            workspacePath,
            logger,
          });
          if (!runFailure) branchPushed = true;
        }
      } finally {
        if (finish && prepared) {
          finishResult = await runFinish({
            finish,
            branch: branchPushed ? { name: branchName, baseBranch } : undefined,
            contexts: injectedGitAndWorkspaceFnsInput.contextResults.map((entry) => ({
              context: entry.context as unknown as Context<CV>,
              result: entry.result as unknown as ContextResult<RV>['result'],
              pushed: branchPushed && entry.outcome === 'pushed',
            })),
            prepareResult,
            failed: runFailure !== undefined,
            lumpVariables,
            projectRoot,
            workflowProjectRoot,
            workspacePath,
            finishTimeoutMillis,
            onCommandOutput,
            logger,
            lumpName,
          });
        }
      }
    }
  } finally {
    runFailure = await teardownWorkspace({
      teardownWorkspaceFn,
      fnsInput: injectedGitAndWorkspaceFnsInput,
      workspacePath,
      logger,
      existingFailure: runFailure,
    });
  }

  if (runFailure) {
    return failure({
      ...runFailure.data,
      contextResults: injectedGitAndWorkspaceFnsInput.contextResults,
    });
  }

  return success({
    branchName,
    contextNames,
    contextResults: injectedGitAndWorkspaceFnsInput.contextResults,
    ...(finishResult !== undefined ? { finishResult } : {}),
  });
}

export type RunContextListResult = Awaited<ReturnType<typeof runContextList>>;
