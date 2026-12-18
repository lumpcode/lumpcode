import { Context, type Contexts, ContextStatus, type Failure, Logger, LumpTrigger, LumpVariables, type Success } from "../../types";
import { getContextStatus } from "../getContextStatus";
import { CodeBasePathsError, sourceContexts } from "../sourceContexts";
import { GitCommitMessageFn } from "../../types/GitCommitMessageFn";
import { failure, success } from "../../utils";
import {
    refreshRemoteTrackingRefs,
    type RefreshRemoteTrackingRefsFn,
} from "../refreshRemoteTrackingRefs";

export type GetToDoContextListFailure = {
    message: string;
    /** Set when a requested context name cannot be run. */
    code?: 'contextName';
};

type ContextSourcingParams<V extends LumpVariables> = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    contexts: Contexts<any, V>;
    /** The branch the contexts are sourced for (`ContextsInput.discoveryBranch`). Omitted: `baseBranch`. */
    discoveryBranch?: string;
    lumpVariables: V;
    /** What asked for the work, passed to `contexts`. Default `'run'`. */
    trigger?: LumpTrigger;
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

/** A reserved context that cannot run any more, and why. */
export type DroppedContext = { name: string; reason: string };

export async function getToDoContextList<V extends LumpVariables = LumpVariables>(params: ContextSourcingParams<V> & {
    /**
     * When set, the result is that one context if it is `toDo` and its
     * `dependsOnContexts` are `finished`. Priority does not apply.
     */
    contextName?: string;
}): Promise<Success<Context[]> | Failure<GetToDoContextListFailure>> {
    const { logger, contextName } = params;
    const loaded = await loadContextsAndStatuses(params);
    if (!loaded.success) return loaded;
    const { contextList, contextStatusMap } = loaded.data;

    if (contextName !== undefined) {
        const selected = selectNamedContext({ contextName, contextList, contextStatusMap });
        if (!selected.success) return selected;
        logger?.verbose(`contextListToDo ${JSON.stringify(selected.data)}`);
        return selected;
    }

    const contextListToDo = contextList
        .filter((context) => contextIsRunnable(context, contextStatusMap))
        .sort((a, b) => (a.options?.priority || 0) - (b.options?.priority || 0));

    logger?.verbose(`contextListToDo ${JSON.stringify(contextListToDo)}`);

    return success(contextListToDo);
}

/**
 * The reserved `contextNames` that can still run, in reserved order, with their current
 * variables: still in the list, still `toDo`, `dependsOnContexts` finished. The others are
 * dropped with a reason. No re-ranking.
 */
export async function getReservedContextList<V extends LumpVariables = LumpVariables>(
    params: ContextSourcingParams<V> & { contextNames: string[] },
): Promise<Success<{ contexts: Context[]; droppedContexts: DroppedContext[] }> | Failure<GetToDoContextListFailure>> {
    const loaded = await loadContextsAndStatuses(params);
    if (!loaded.success) return loaded;
    const { contextList, contextStatusMap } = loaded.data;
    const contexts: Context[] = [];
    const droppedContexts: DroppedContext[] = [];
    for (const name of params.contextNames) {
        const selected = selectNamedContext({ contextName: name, contextList, contextStatusMap });
        if (selected.success) contexts.push(...selected.data);
        else droppedContexts.push({ name, reason: selected.data.message });
    }
    params.logger?.verbose(`reserved contexts ${JSON.stringify(contexts.map((c) => c.name))}`);
    return success({ contexts, droppedContexts });
}

async function loadContextsAndStatuses<V extends LumpVariables>(
    params: ContextSourcingParams<V>,
): Promise<Success<{ contextList: Context[]; contextStatusMap: Map<string, ContextStatus> }> | Failure<GetToDoContextListFailure>> {
    const {
        contexts,
        discoveryBranch,
        lumpVariables,
        trigger = 'run',
        gitCommitMessageFn,
        projectRoot,
        baseBranch,
        logger,
        refreshRemoteTrackingRefsFn = refreshRemoteTrackingRefs,
    } = params;

    let sourced: Awaited<ReturnType<typeof sourceContexts>>;
    try {
        sourced = await sourceContexts({
            contexts,
            projectRoot,
            discoveryBranch: discoveryBranch ?? baseBranch,
            lumpVariables,
            trigger,
        });
    } catch (error) {
        // A failed repo walk is a sourcing failure; an author throw propagates.
        if (error instanceof CodeBasePathsError) return failure({ message: error.message });
        throw error;
    }
    if (!sourced.success) return failure({ message: sourced.data });
    const contextList: Context[] = sourced.data;

    const allCtxNames = contextList.flatMap(context => [context.name, ...(context.options?.dependsOnContexts ?? [])]);
    const allCtxNamesSet = new Set(allCtxNames);
    const allCtxNamesList = Array.from(allCtxNamesSet);

    const refreshResult = await refreshRemoteTrackingRefsFn({ projectRoot });
    let contextStatusMap: Map<string, ContextStatus>;

    if (!refreshResult.success) {
        logger?.warn(
            `Failed to refresh remote-tracking refs for context status; treating contexts as toDo: ${refreshResult.data}`,
        );
        contextStatusMap = new Map(allCtxNamesList.map((name) => [name, 'toDo' as const]));
    } else {
        const contextStatusList = await Promise.all(
            allCtxNamesList.map((contextName) =>
                getContextStatus({
                    contextName,
                    contextVariables: {}, // TODO: Remove contextVariables from getContextStatus, really not needed
                    gitCommitMessageFn,
                    lumpVariables,
                    projectRoot,
                    baseBranch,
                    logger,
                    skipFetch: true,
                }),
            ),
        );
        contextStatusMap = new Map(
            allCtxNamesList.map((contextName, i) => [contextName, contextStatusList[i]!]),
        );
    }

    return success({ contextList, contextStatusMap });
}

function contextIsRunnable(
    context: Context,
    contextStatusMap: Map<string, ContextStatus>,
): boolean {
    const contextStatus = contextStatusMap.get(context.name);
    if (contextStatus && contextStatus !== 'toDo') return false;

    const deps = context.options?.dependsOnContexts;
    if (deps && deps.length > 0) {
        return deps.every((dep) => contextStatusMap.get(dep) === 'finished');
    }

    return true;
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

    const status = contextStatusMap.get(contextName);
    if (status && status !== 'toDo') {
        const notToDo: GetToDoContextListFailure = {
            message: `Context "${contextName}" is not toDo (it is ${status}).`,
            code: 'contextName',
        };
        return failure(notToDo);
    }

    const unmet = (named.options?.dependsOnContexts ?? []).filter(
        (dep) => contextStatusMap.get(dep) !== 'finished',
    );
    if (unmet.length > 0) {
        const waiting: GetToDoContextListFailure = {
            message: `Context "${contextName}" is waiting on dependsOnContexts: ${unmet.join(', ')}.`,
            code: 'contextName',
        };
        return failure(waiting);
    }

    return success([named]);
}
