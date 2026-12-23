import type {
  ContextList,
  Failure,
  JsonObject,
  Logger,
  LumpVariables,
  RunLumpFailureData,
} from '../../types';
import type { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import type { GitDiscardFn } from '../../types/GitDiscardFn';
import type { RunLumpInput } from '../../usages';
import { defaultGitDiscardFn } from '../../usages/runLump/defaultInjectedFns';
import { createConsoleLogger, failure, isBranchName, isProjectRoot, success } from '../../utils';
import { createOnce } from '../createOnce';
import { ABORT_MESSAGE, abortedFailure, runContextWorkflow } from './contextWorkflow';
import {
  commitContextChanges,
  discardContextChanges,
  pushBranchChanges,
  readWorkspaceHeadSha,
  setupWorkspace,
  teardownWorkspace,
} from './gitHooks';

export type RunContextListParams<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
> = Required<Pick<
  RunLumpInput<V, RV>,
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
  workflowProjectRoot?: RunLumpInput<V, RV>['workflowProjectRoot'];
  /** Workflow deadline per context. Omitted: 2 hours. */
  timeoutMillis?: number;
  logger?: Logger;
  /** When aborted, in-flight calls are killed and the run stops. */
  signal?: AbortSignal;
  onCommandOutput?: RunLumpInput<V, RV>['onCommandOutput'];
  lumpName?: string;
  createAgent?: RunLumpInput<V, RV>['createAgent'];
  createGit?: RunLumpInput<V, RV>['createGit'];
  /** Runs for a `push: false` context, where its commit would. Omitted: `defaultGitDiscardFn`. */
  gitDiscardFn?: GitDiscardFn;
};

export async function runContextList<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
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
  workflow,
  timeoutMillis,
  setupWorkspaceFn,
  teardownWorkspaceFn,
  getKeepHistoryFilePathFn,
  logger: loggerInput,
  signal,
  onCommandOutput,
  lumpName,
  createAgent,
  createGit,
}: RunContextListParams<V, RV>) {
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
  const batchOnceStore = createOnce({ logger });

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
            workflow,
            timeoutMillis,
            signal,
            onCommandOutput,
            logger,
            createAgent,
            createGit,
            workBranch: branchName,
            lumpName,
            getKeepHistoryFilePathFn,
            batchOnceStore,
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
  });
}

export type RunContextListResult = Awaited<ReturnType<typeof runContextList>>;
