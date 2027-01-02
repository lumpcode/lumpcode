import {
  type DroppedContext,
  getReservedContextList,
  getToDoContextList,
  type RefreshRemoteTrackingRefsFn,
  runContextList,
} from '../../helpers';
import type { Agent, BranchFn, CommandOutputEvent, Context, ContextResult, Contexts, CreateAgentInput, CreateGitInput, Failure, FinishFn, Git, GitAddCommitFn, GitCommitMessageFn, GitDiscardFn, GitPushFn, JsonObject, JsonSchemaValidatorFn, JsonValue, Logger, LumpTrigger, LumpVariables, PrepareFn, RunLumpFailureData, SetupWorkspaceFn, Success, TeardownWorkspaceFn, WorkflowFn } from '../../types';
import { createConsoleLogger, failure, set, success } from '../../utils';
import { defaultGitAddCommitFn, defaultGitCommitMessageFn, defaultGitDiscardFn, defaultGitPushFn, defaultSetupWorkspaceFn, defaultTeardownWorkspaceFn } from './defaultInjectedFns';

export async function runLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
  FR extends JsonValue = JsonValue,
>(input: RunLumpInput<V, RV, CV, P, FR>): Promise<
  Success<RunLumpOutput>
  | Failure<RunLumpFailureData>
> {
  const {
    baseBranch,
    branchFn,
    lumpVariables: lumpVariablesInput,
    contexts,
    discoveryBranch,
    gitAddCommitFn = defaultGitAddCommitFn,
    gitCommitMessageFn = defaultGitCommitMessageFn,
    gitPushFn = defaultGitPushFn,
    gitDiscardFn = defaultGitDiscardFn,
    numberOfContextsPerBranch = 1,
    projectRoot,
    workflowProjectRoot,
    prepare,
    workflow,
    finish,
    setupWorkspaceFn = defaultSetupWorkspaceFn,
    teardownWorkspaceFn = defaultTeardownWorkspaceFn,
    getKeepHistoryFilePathFn = () => undefined,
    logger: loggerInput,
    signal,
    refreshRemoteTrackingRefsFn,
    onCommandOutput,
    lumpName,
    contextName,
    reservedContexts,
    trigger = 'run',
    timeoutMillis,
    finishTimeoutMillis,
    createAgent,
    createGit,
    validateJsonSchema,
  } = input;

  if (typeof workflow !== 'function') {
    return failure({ message: 'RunLumpInput needs a workflow.' });
  }

  const lumpVariables = (lumpVariablesInput ?? {}) as V;
  const logger = loggerInput ?? createConsoleLogger({});

  const statusParams = { lumpVariables, projectRoot, baseBranch, gitCommitMessageFn, logger, refreshRemoteTrackingRefsFn };
  let nextContextsForBranchList: Context[];
  let droppedContexts: DroppedContext[] | undefined;

  if (reservedContexts !== undefined) {
    const reserved = await getReservedContextList({ ...statusParams, reservedContexts });
    if (!reserved.success) {
      return failure({ message: 'Error in runLump: Failed to get the reserved contexts. Original Error: ' + reserved.data.message });
    }
    nextContextsForBranchList = reserved.data.contexts;
    droppedContexts = reserved.data.droppedContexts;
    for (const dropped of droppedContexts) logger.info(`context ${dropped.name} dropped: ${dropped.reason}`);
  } else {
    const contextListToDoResult = await getToDoContextList({
      ...statusParams,
      contexts,
      discoveryBranch: discoveryBranch ?? baseBranch,
      trigger,
      contextName,
    });

    if (!contextListToDoResult.success) {
      if (contextListToDoResult.data.code === 'contextName') {
        return failure({ message: contextListToDoResult.data.message });
      }
      return set(
        contextListToDoResult,
        ['data', 'message'],
        'Error in runLump: Failed to get to do context list. Original Error: ' + contextListToDoResult.data.message,
      );
    }

    const contextListToDo = contextListToDoResult.data;
    nextContextsForBranchList = contextName === undefined
      ? contextListToDo.slice(0, numberOfContextsPerBranch)
      : contextListToDo;
  }

  if (nextContextsForBranchList.length === 0) {
    logger.verbose('no next contexts for branch');
    return success({
      result: {
        updatedGroupStatusRecord: {
          data: {},
        },
        branchName: '',
        contextNames: [],
        ...(droppedContexts ? { droppedContexts } : {}),
      },
    });
  }

  const runResult = await runContextList({
    baseBranch: baseBranch,
    branchFn: branchFn,
    lumpVariables: lumpVariables,
    contextList: nextContextsForBranchList,
    gitAddCommitFn,
    gitCommitMessageFn,
    gitPushFn,
    gitDiscardFn,
    projectRoot,
    ...(workflowProjectRoot !== undefined ? { workflowProjectRoot } : {}),
    ...(prepare ? { prepare } : {}),
    workflow: workflow as WorkflowFn<V, RV, CV, JsonObject, P>,
    ...(finish ? { finish } : {}),
    timeoutMillis,
    ...(finishTimeoutMillis !== undefined ? { finishTimeoutMillis } : {}),
    createAgent,
    createGit,
    setupWorkspaceFn,
    teardownWorkspaceFn,
    logger,
    getKeepHistoryFilePathFn,
    signal,
    onCommandOutput,
    lumpName,
    ...(validateJsonSchema !== undefined ? { validateJsonSchema } : {}),
  });

  if (!runResult.success) {
    return set(
      runResult,
      ['data', 'message'],
      'Error in runLump: Failed to run the context list. Original Error: ' + runResult.data.message,
    );
  }

  return success({
    result: { ...runResult.data, ...(droppedContexts ? { droppedContexts } : {}) },
  });
}

export interface RunLumpInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
  FR extends JsonValue = JsonValue,
> {
  projectRoot: string;
  /**
     * `WorkflowInput.projectRoot`, when the run happens in another tree than the project's own
     * (a worker's execution worktree): the main worktree, for its ignored local files. Omitted:
     * `projectRoot`.
     */
  workflowProjectRoot?: string;
  baseBranch: string;
  branchFn: BranchFn<V>;
  /** The lump's contexts: a literal list, or a function of `ContextsInput`. */
  contexts: Contexts<CV, V>;
  /** The branch the contexts are sourced for (`ContextsInput.discoveryBranch`). Omitted: `baseBranch`. */
  discoveryBranch?: string;
  /** Runs once per batch after workspace setup and before the workflow loop. */
  prepare?: PrepareFn<V, CV, P>;
  workflow: WorkflowFn<V, RV, CV, JsonObject, P>;
  /** Runs once per batch in `finally` after the workflow loop and push, before teardown / followup handover. */
  finish?: FinishFn<V, RV, CV, P, FR>;
  /** Host-supplied agent. Omitted: core's default agent. */
  createAgent?: (input: CreateAgentInput<V>) => Agent;
  /** Validates plain JSON Schema `answerFormat`s in workflows (the CLI injects one). Omitted: only Standard JSON Schemas. */
  validateJsonSchema?: JsonSchemaValidatorFn;
  /** Host-supplied `WorkflowInput.git` (the CLI's locked one). Omitted: core's unlocked fallback. */
  createGit?: (input: CreateGitInput) => Git<never>;
  /**
     * Workflow deadline per context (and for `prepare`).
     * Omitted: 2 hours.
     */
  timeoutMillis?: number;
  /**
     * Deadline for `finish`.
     * Omitted: 5 minutes.
     */
  finishTimeoutMillis?: number;
  numberOfContextsPerBranch?: number;
  lumpVariables?: V;
  gitAddCommitFn?: GitAddCommitFn;
  gitCommitMessageFn?: GitCommitMessageFn<V>;
  gitPushFn?: GitPushFn;
  /** Runs for a context that returned `push: false`. Default: `git reset --hard && git clean -fd`. */
  gitDiscardFn?: GitDiscardFn;
  setupWorkspaceFn?: SetupWorkspaceFn;
  teardownWorkspaceFn?: TeardownWorkspaceFn;
  logger?: Logger;
  getKeepHistoryFilePathFn?: (context: Context) => string | undefined;
  /** When aborted, in-flight calls are killed and the run stops. */
  signal?: AbortSignal;
  /**
     * Optional one-shot remote refresh before context status (CLI locks this).
     * Defaults to unlocked core `refreshRemoteTrackingRefs` inside getToDoContextList.
     */
  refreshRemoteTrackingRefsFn?: RefreshRemoteTrackingRefsFn;
  /** Live call feed. Omitted callers keep today's buffered command output. */
  onCommandOutput?: (event: CommandOutputEvent) => void;
  /** Names the per-call systemd scope unit (`lump-<lumpName>-<context>-<random>.scope`). */
  lumpName?: string;
  /**
     * Run this context when it is `toDo` and its `dependsOnContexts` are `finished`.
     * Priority and `numberOfContextsPerBranch` do not choose a different context.
     */
  contextName?: string;
  /**
     * The contexts a planner reserved, in run order. When set, runs exactly those still `toDo`
     * with `dependsOnContexts` finished, using their persisted variables without re-running
     * `contexts`; the others land in `result.droppedContexts`. No re-ranking;
     * `numberOfContextsPerBranch` and `contextName` are ignored.
     */
  reservedContexts?: Context<CV>[];
  /** What asked for the work, passed to `contexts`. Default `'run'`. */
  trigger?: LumpTrigger;
}

export interface RunLumpOutput {
  /** `contextResults` is absent when the run had no to-do contexts. */
  result: {
    branchName: string;
    contextNames: string[];
    contextResults?: ContextResult[];
    /** JSON value returned by `finish`, if any. */
    finishResult?: JsonValue;
    /** Reserved contexts that failed validation (`reservedContexts` runs only). */
    droppedContexts?: DroppedContext[];
  };
}
