import type {
  Context,
  Failure,
  FinishBranch,
  FinishContext,
  FinishFn,
  JsonObject,
  JsonValue,
  Logger,
  LumpVariables,
  PrepareFn,
  ProjectRoot,
  RunLumpFailureData,
  WorkspacePath,
} from '../../types';
import type { RunLumpInput } from '../../usages';
import { createWorkflowRuntime } from '../createWorkflowRuntime/main';
import { abortedFailure, isAbortError } from './contextWorkflow';

export const FIVE_MINUTES_MS = 5 * 60 * 1000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isJsonValue(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return false;
    seen.add(value);
    const ok = value.every((item) => isJsonValue(item, seen));
    seen.delete(value);
    return ok;
  }
  if (!isPlainObject(value)) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  const ok = Object.values(value).every((item) => isJsonValue(item, seen));
  seen.delete(value);
  return ok;
}

function abortError(): Error {
  const error = new Error('Process aborted');
  error.name = 'AbortError';
  return error;
}

async function raceWithSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw abortError();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // Never leave `aborted` unhandled if `work` settles or throws first and `signal` aborts later.
  aborted.catch(() => undefined);
  try {
    const work = Promise.resolve().then(fn);
    // Prevent an unhandled rejection if `work` rejects after `aborted` already won the race.
    work.catch(() => undefined);
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function runPrepare<
  V extends LumpVariables,
  CV extends JsonObject,
  P,
>(input: {
  prepare: PrepareFn<V, CV, P>;
  contexts: readonly Context<CV>[];
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workflowProjectRoot: ProjectRoot | undefined;
  workspacePath: WorkspacePath;
  timeoutMillis: number | undefined;
  signal: AbortSignal | undefined;
  onCommandOutput: RunLumpInput<V>['onCommandOutput'];
  logger: Logger;
  lumpName: string | undefined;
}): Promise<{ value?: P; failure?: Failure<RunLumpFailureData> }> {
  const {
    prepare,
    contexts,
    lumpVariables,
    projectRoot,
    workflowProjectRoot,
    workspacePath,
    timeoutMillis,
    signal,
    onCommandOutput,
    logger,
    lumpName,
  } = input;

  if (signal?.aborted) return { failure: abortedFailure() };

  const runtime = createWorkflowRuntime({
    context: { name: 'prepare', variables: {} },
    lumpVariables,
    projectRoot,
    workspacePath,
    ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
    signal,
    onCommandOutput,
    logger,
    lumpName,
  });

  try {
    const value = await raceWithSignal(runtime.signal, () =>
      Promise.resolve(prepare({
        contexts,
        lumpVariables,
        projectRoot: workflowProjectRoot ?? projectRoot,
        workspacePath,
        shell: runtime.shell,
        log: runtime.log,
        signal: runtime.signal,
      })),
    );
    return { value };
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      return { failure: abortedFailure() };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      failure: {
        success: false,
        data: { message, reason: 'prepareThrew' },
      },
    };
  } finally {
    await runtime.endScope();
  }
}

export async function runFinish<
  V extends LumpVariables,
  RV extends JsonObject,
  CV extends JsonObject,
  P,
  FR extends JsonValue,
>(input: {
  finish: FinishFn<V, RV, CV, P, FR>;
  branch: FinishBranch | undefined;
  contexts: readonly FinishContext<CV, RV>[];
  prepareResult: P;
  failed: boolean;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workflowProjectRoot: ProjectRoot | undefined;
  workspacePath: WorkspacePath;
  finishTimeoutMillis: number | undefined;
  onCommandOutput: RunLumpInput<V, RV>['onCommandOutput'];
  logger: Logger;
  lumpName: string | undefined;
}): Promise<JsonValue | undefined> {
  const {
    finish,
    branch,
    contexts,
    prepareResult,
    failed,
    lumpVariables,
    projectRoot,
    workflowProjectRoot,
    workspacePath,
    finishTimeoutMillis,
    onCommandOutput,
    logger,
    lumpName,
  } = input;

  const runtime = createWorkflowRuntime({
    context: { name: 'finish', variables: {} },
    lumpVariables,
    projectRoot,
    workspacePath,
    timeoutMillis: finishTimeoutMillis ?? FIVE_MINUTES_MS,
    onCommandOutput,
    logger,
    lumpName,
  });

  try {
    const value = await raceWithSignal(runtime.signal, () =>
      Promise.resolve(finish({
        branch,
        contexts,
        prepareResult,
        failed,
        lumpVariables,
        projectRoot: workflowProjectRoot ?? projectRoot,
        workspacePath,
        shell: runtime.shell,
        log: runtime.log,
        signal: runtime.signal,
      })),
    );
    if (value === undefined) return undefined;
    if (!isJsonValue(value)) {
      logger.warn('finish hook returned a non-JSON value; ignoring finishResult');
      return undefined;
    }
    return value;
  } catch (error) {
    const message = isAbortError(error)
      ? `timed out after ${finishTimeoutMillis ?? FIVE_MINUTES_MS} ms`
      : error instanceof Error ? error.message : String(error);
    logger.error(`finish hook failed: ${message}`);
    return undefined;
  } finally {
    await runtime.endScope();
  }
}
