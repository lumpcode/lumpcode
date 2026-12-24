import type { Context, ContextStatus, Logger, LumpTrigger, LumpVariables } from '../../types';
import { type Contexts, type Failure, type Success } from '../../types';
import type { GitCommitMessageFn } from '../../types/GitCommitMessageFn';
import { failure, success } from '../../utils';
import { getContextStatus } from '../getContextStatus';
import {
  refreshRemoteTrackingRefs,
  type RefreshRemoteTrackingRefsFn,
} from '../refreshRemoteTrackingRefs';
import { CodeBasePathsError, sourceContexts } from '../sourceContexts';
import { validateContexts } from '../validateContexts';

export type GetToDoContextListFailure = {
  message: string;
  /** Set when a requested context name cannot be run. */
  code?: 'contextName';
};

type ContextStatusParams<V extends LumpVariables> = {
  lumpVariables: V;
  gitCommitMessageFn: GitCommitMessageFn<V>;
  projectRoot: string;
  baseBranch: string;
  logger?: Logger;
  /**
     * One refresh before status reads. Defaults to unlocked core refresh.
     * CLI injects a git-common-dir-locked wrapper.
     */
  refreshRemoteTrackingRefsFn?: RefreshRemoteTrackingRefsFn;
};

type ContextSourcingParams<V extends LumpVariables> = ContextStatusParams<V> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contexts: Contexts<any, V>;
  /** The branch the contexts are sourced for (`ContextsInput.discoveryBranch`). Omitted: `baseBranch`. */
  discoveryBranch?: string;
  /** What asked for the work, passed to `contexts`. Default `'run'`. */
  trigger?: LumpTrigger;
};

/** A reserved context that cannot run any more, and why. */
export type DroppedContext = { name: string; reason: string };

export async function getToDoContextList<V extends LumpVariables = LumpVariables>(params: ContextSourcingParams<V> & {
  /**
     * When set, the result is that one context if it is `toDo` and its
     * `dependsOnContexts` are `finished`. Priority does not apply.
     */
  contextName?: string;
}): Promise<Success<Context[]> | Failure<GetToDoContextListFailure>> {
  const { contexts, discoveryBranch, lumpVariables, trigger = 'run', projectRoot, baseBranch, logger, contextName } = params;
  let sourced: Awaited<ReturnType<typeof sourceContexts>>;
  try {
    sourced = await sourceContexts({ contexts, projectRoot, discoveryBranch: discoveryBranch ?? baseBranch, lumpVariables, trigger });
  } catch (error) {
    if (error instanceof CodeBasePathsError) return failure({ message: error.message });
    throw error;
  }
  if (!sourced.success) return failure({ message: sourced.data });
  const contextList = sourced.data;
  const contextStatusMap = await loadContextStatuses({ ...params, contextList });

  if (contextName !== undefined) {
    const selected = selectNamedContext({ contextName, contextList, contextStatusMap });
    if (!selected.success) return selected;
    logger?.verbose(`contextListToDo ${JSON.stringify(selected.data)}`);
    return selected;
  }

  const contextListToDo = contextList
    .filter((context) => contextNotRunnableReason(context, contextStatusMap) === undefined)
    .sort((a, b) => (a.options?.priority || 0) - (b.options?.priority || 0));

  logger?.verbose(`contextListToDo ${JSON.stringify(contextListToDo)}`);

  return success(contextListToDo);
}

/**
 * The reserved `reservedContexts` that can still run, in reserved order: still `toDo`,
 * `dependsOnContexts` finished. Uses the planned contexts directly without re-running `contexts`;
 * the others are dropped with a reason. No re-ranking.
 */
export async function getReservedContextList<V extends LumpVariables = LumpVariables>(
  params: ContextStatusParams<V> & { reservedContexts: Context[] },
): Promise<Success<{ contexts: Context[]; droppedContexts: DroppedContext[] }> | Failure<GetToDoContextListFailure>> {
  const validated = validateContexts(params.reservedContexts);
  if (!validated.success) return failure({ message: validated.data });
  const contextStatusMap = await loadContextStatuses({ ...params, contextList: validated.data });
  const contexts: Context[] = [];
  const droppedContexts: DroppedContext[] = [];
  for (const context of validated.data) {
    const reason = contextNotRunnableReason(context, contextStatusMap);
    if (reason === undefined) contexts.push(context);
    else droppedContexts.push({ name: context.name, reason });
  }
  params.logger?.verbose(`reserved contexts ${JSON.stringify(contexts.map((c) => c.name))}`);
  return success({ contexts, droppedContexts });
}

async function loadContextStatuses<V extends LumpVariables>(
  params: ContextStatusParams<V> & { contextList: Context[] },
): Promise<Map<string, ContextStatus>> {
  const {
    contextList,
    lumpVariables,
    gitCommitMessageFn,
    projectRoot,
    baseBranch,
    logger,
    refreshRemoteTrackingRefsFn = refreshRemoteTrackingRefs,
  } = params;

  const allCtxNamesList = Array.from(
    new Set(contextList.flatMap((context) => [context.name, ...(context.options?.dependsOnContexts ?? [])])),
  );

  const refreshResult = await refreshRemoteTrackingRefsFn({ projectRoot });
  if (!refreshResult.success) {
    logger?.warn(
      `Failed to refresh remote-tracking refs for context status; treating contexts as toDo: ${refreshResult.data}`,
    );
    return new Map(allCtxNamesList.map((name) => [name, 'toDo' as const]));
  }

  const contextStatusList = await Promise.all(
    allCtxNamesList.map((contextName) =>
      getContextStatus({
        contextName,
        contextVariables: {},
        gitCommitMessageFn,
        lumpVariables,
        projectRoot,
        baseBranch,
        logger,
        skipFetch: true,
      }),
    ),
  );
  return new Map(
    allCtxNamesList.map((contextName, i) => [contextName, contextStatusList[i]!]),
  );
}

function contextNotRunnableReason(
  context: Context,
  contextStatusMap: Map<string, ContextStatus>,
): string | undefined {
  const status = contextStatusMap.get(context.name);
  if (status && status !== 'toDo') {
    return `Context "${context.name}" is not toDo (it is ${status}).`;
  }

  const unmet = (context.options?.dependsOnContexts ?? []).filter(
    (dep) => contextStatusMap.get(dep) !== 'finished',
  );
  if (unmet.length > 0) {
    return `Context "${context.name}" is waiting on dependsOnContexts: ${unmet.join(', ')}.`;
  }

  return undefined;
}

function selectNamedContext(input: {
  contextName: string;
  contextList: Context[];
  contextStatusMap: Map<string, ContextStatus>;
}): Success<Context[]> | Failure<GetToDoContextListFailure> {
  const { contextName, contextList, contextStatusMap } = input;
  const named = contextList.find((context) => context.name === contextName);
  if (!named) {
    const missing: GetToDoContextListFailure = {
      message: `Context "${contextName}" is not in the context list.`,
      code: 'contextName',
    };
    return failure(missing);
  }

  const reason = contextNotRunnableReason(named, contextStatusMap);
  if (reason !== undefined) {
    return failure<GetToDoContextListFailure>({ message: reason, code: 'contextName' });
  }

  return success([named]);
}
