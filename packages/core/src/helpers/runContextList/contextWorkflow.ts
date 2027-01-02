import type {
  BranchName,
  Context,
  ContextResult,
  Failure,
  HistoryEntry,
  JsonObject,
  Logger,
  LumpVariables,
  ProjectRoot,
  RunLumpFailureData,
  WorkflowResult,
  WorkspacePath,
} from '../../types';
import type { RunLumpInput } from '../../usages';
import { appendHistoryEntry } from '../../utils';
import { createUnlockedGit } from '../createUnlockedGit';
import { createWorkflowRuntime } from '../createWorkflowRuntime/main';

export const ABORT_MESSAGE = 'Process aborted';

export function abortedFailure(): Failure<RunLumpFailureData> {
  return {
    success: false,
    data: {
      message: ABORT_MESSAGE,
      reason: 'aborted',
    },
  };
}

export type ContextWorkflowOutcome<RV extends JsonObject> = {
  record: Pick<ContextResult<RV>, 'outcome' | 'result'>;
  failure: Failure<RunLumpFailureData> | undefined;
};

/** The outcome of a context the run never started because it was already aborted. */
export function abortedContextOutcome<RV extends JsonObject>(): ContextWorkflowOutcome<RV> {
  return {
    record: {
      outcome: 'aborted',
      result: { succeeded: false, push: false, message: ABORT_MESSAGE },
    },
    failure: abortedFailure(),
  };
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'name' in error
    && (error as { name: string }).name === 'AbortError'
  );
}

function normalizeWorkflowResult<RV extends JsonObject>(
  value: WorkflowResult<RV> | void,
): ContextResult<RV>['result'] {
  const result = value ?? {};
  return {
    succeeded: result.succeeded ?? true,
    push: result.push ?? true,
    ...(result.message !== undefined ? { message: result.message } : {}),
    ...(result.commitMessage?.trim() ? { commitMessage: result.commitMessage.trim() } : {}),
    ...(result.variables !== undefined ? { variables: result.variables } : {}),
  };
}

export type ContextWorkflowInput<
  V extends LumpVariables,
  RV extends JsonObject,
> = {
  context: Context;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workflowProjectRoot: ProjectRoot | undefined;
  workspacePath: WorkspacePath;
  workflow: RunLumpInput<V, RV>['workflow'];
  timeoutMillis: number | undefined;
  signal: AbortSignal | undefined;
  onCommandOutput: RunLumpInput<V, RV>['onCommandOutput'];
  logger: Logger;
  createAgent: RunLumpInput<V, RV>['createAgent'];
  createGit: RunLumpInput<V, RV>['createGit'];
  validateJsonSchema?: RunLumpInput<V, RV>['validateJsonSchema'];
  workBranch: BranchName;
  lumpName: string | undefined;
  getKeepHistoryFilePathFn: NonNullable<RunLumpInput<V, RV>['getKeepHistoryFilePathFn']>;
  prepareResult: unknown;
};

export async function runContextWorkflow<
  V extends LumpVariables,
  RV extends JsonObject,
>(input: ContextWorkflowInput<V, RV>): Promise<ContextWorkflowOutcome<RV>> {
  const {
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
    createGit = createUnlockedGit,
    validateJsonSchema,
    workBranch,
    lumpName,
    getKeepHistoryFilePathFn,
    prepareResult,
  } = input;

  let { record } = abortedContextOutcome<RV>();
  let contextFailure: Failure<RunLumpFailureData> | undefined;

  async function writeHistory(entry: HistoryEntry<V, RV>): Promise<void> {
    const keepHistoryFilePath = getKeepHistoryFilePathFn(context) || '';
    if (keepHistoryFilePath.length === 0) return;
    const appendResult = await appendHistoryEntry({
      filePath: keepHistoryFilePath,
      entry,
    });
    if (!appendResult.success) {
      logger.warn(
        `Failed to append history entry to ${keepHistoryFilePath}: ${appendResult.data}`,
      );
    }
  }

  async function settleWorkflow(
    normalized: ContextResult<RV>['result'],
  ): Promise<void> {
    onCommandOutput?.({
      kind: 'workflowEnd',
      contextName: context.name,
      result: normalized,
    });
    await writeHistory({
      commandResult: normalized.message ?? '',
      commandSucceeded: normalized.succeeded,
      context,
      prompt: '',
      lumpVariables,
      projectRoot,
      kind: 'workflow',
      workflowResult: normalized,
      ...(normalized.variables !== undefined ? { variables: normalized.variables } : {}),
    });
  }

  const runtime = createWorkflowRuntime({
    context,
    lumpVariables,
    projectRoot,
    workspacePath,
    ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
    signal,
    onCommandOutput,
    logger,
    createAgent,
    lumpName,
    onHistoryEntry: writeHistory,
    ...(validateJsonSchema !== undefined ? { validateJsonSchema } : {}),
  });

  try {
    const git = createGit({ projectRoot, workspacePath, workBranch });
    const returned = await workflow({
      context,
      lumpVariables,
      projectRoot: workflowProjectRoot ?? projectRoot,
      workspacePath,
      prepareResult: prepareResult as never,
      signal: runtime.signal,
      agent: runtime.agent,
      shell: runtime.shell,
      git,
      log: runtime.log,
    });
    // A workflow that returns after its deadline or the run's abort (e.g. it caught the
    // AbortError) is still timed out or aborted: never commit or push it.
    if (runtime.signal.aborted) {
      await settleWorkflow(record.result);
      contextFailure = abortedFailure();
    } else {
      const normalized = normalizeWorkflowResult(returned);
      record = {
        outcome: normalized.push ? 'pushed' : 'notPushed',
        result: normalized,
      };
      await settleWorkflow(normalized);
    }
  } catch (error) {
    if (isAbortError(error)) {
      await settleWorkflow(record.result);
      contextFailure = abortedFailure();
    } else {
      const message = error instanceof Error ? error.message : String(error);
      const result = { succeeded: false, push: false, message };
      record = { outcome: 'failed', result };
      await settleWorkflow(result);
      contextFailure = {
        success: false,
        data: { message, reason: 'workflowThrew' },
      };
    }
  } finally {
    await runtime.endScope();
  }

  return { record, failure: contextFailure };
}
