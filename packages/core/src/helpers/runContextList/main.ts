import { execAsync } from '../execAsync';
import { 
    ContextList,  
    ContextResult,
    RunLumpFailureData,
    Failure,
    HistoryEntry,
    Logger,
    LumpVariables,
    Maybe,
    MaybePromise,
    JsonObject,
    Success,
    WorkflowResult,
} from "../../types";
import {
    appendHistoryEntry,
    createConsoleLogger,
    failure,
    formatExecFailureMessage,
    success,
} from '../../utils';
import { GitAndWorkspaceFnsInput } from '../../types/GitAndWorkspaceFnsInput';
import { GitDiscardFn } from '../../types/GitDiscardFn';
import { defaultGitDiscardFn } from '../../usages/runLump/defaultInjectedFns';
import type { RunLumpInput } from '../../usages';
import { createOnce } from '../createOnce';
import { createWorkflowRuntime } from '../createWorkflowRuntime/main';

function normalizeWorkflowResult<RV extends JsonObject>(
    value: WorkflowResult<RV> | void,
): ContextResult<RV>['result'] {
    const result = value ?? {};
    return {
        succeeded: result.succeeded ?? true,
        push: result.push ?? true,
        ...(result.message !== undefined ? { message: result.message } : {}),
        ...(result.variables !== undefined ? { variables: result.variables } : {}),
    };
}

const ABORT_MESSAGE = 'Process aborted';

function abortedFailure(): Failure<RunLumpFailureData> {
    return {
        success: false,
        data: {
            message: ABORT_MESSAGE,
            reason: 'aborted',
        },
    };
}

function isAbortError(error: unknown): boolean {
    return (
        typeof error === 'object'
        && error !== null
        && 'name' in error
        && (error as { name: string }).name === 'AbortError'
    );
}

type GitHookExecOutcome =
    | { status: 'ok' }
    | { status: 'failed'; detail: string };

/**
 * Result-aware runner for `gitAddCommitFn` / `gitDiscardFn` / `gitPushFn`.
 * nullish Success → no-op; empty string / Failure / throw / exec fail → failed.
 */
async function runGitResultHook(input: {
    getResult: () => MaybePromise<Success<Maybe<string>> | Failure<string>>;
    cwd: string;
    logger: Logger;
    execLabel: string;
}): Promise<GitHookExecOutcome> {
    const { getResult, cwd, logger, execLabel } = input;
    try {
        const result = await getResult();
        if (!result.success) {
            return { status: 'failed', detail: result.data };
        }
        const command = result.data;
        if (command == null) {
            return { status: 'ok' };
        }
        if (command === '') {
            return { status: 'failed', detail: 'empty command string' };
        }
        const execResult = await execAsync(command, { cwd });
        logger.verbose(`${execLabel} ${JSON.stringify(execResult)}`);
        if (!execResult.success) {
            return { status: 'failed', detail: execResult.data.message };
        }
        return { status: 'ok' };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { status: 'failed', detail: message };
    }
}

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
    /** Runs for a `push: false` context, where its commit would. Omitted: `defaultGitDiscardFn`. */
    gitDiscardFn?: GitDiscardFn;
}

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
}: RunContextListParams<V, RV>) {
    const logger = loggerInput ?? createConsoleLogger({});
    const contextNames = contextList.map(context => context.name);

    logger.verbose(`contextNames ${JSON.stringify(contextNames)}`);

    const branchName = await branchFn({ contextList, lumpVariables });

    logger.verbose(`branchName ${branchName}`);

    const injectedGitAndWorkspaceFnsInput: GitAndWorkspaceFnsInput = {
        baseBranch,
        branchName,
        contextList,
        workspacePath: '.',
        contextResults: [],
    };

    const { command: setupWorkspaceCommand, workspacePath, afterExec } =
        await setupWorkspaceFn(injectedGitAndWorkspaceFnsInput);

    logger.verbose(`setupWorkspaceCommand ${setupWorkspaceCommand}`);
    logger.verbose(`workspacePath ${workspacePath}`);

    if (setupWorkspaceCommand) {
        const setupWorkspaceCommandExec = await execAsync(setupWorkspaceCommand, {
            cwd: projectRoot,
        });
        logger.verbose(`setupWorkspaceCommandExec ${JSON.stringify(setupWorkspaceCommandExec)}`);
        if (!setupWorkspaceCommandExec.success) {
            return failure({
                message: `Failed to setup the workspace: ${setupWorkspaceCommandExec.data.message}`,
            });
        }

        if (afterExec) {
            await afterExec({ workspacePath });
        }
    }

    const gitStatusCommand = await execAsync(`git status`, { cwd: workspacePath });
    logger.verbose(`gitStatusCommand ${JSON.stringify(gitStatusCommand.data)}`);

    injectedGitAndWorkspaceFnsInput.workspacePath = workspacePath;

    let runFailure: Failure<RunLumpFailureData> | undefined;
    // One once store for the batch: every context of this branch shares it.
    const once = createOnce({ logger });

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

            let contextFailure: Failure<RunLumpFailureData> | undefined;
            let contextRecord: Pick<ContextResult<RV>, 'outcome' | 'result'> = {
                outcome: 'aborted',
                result: { succeeded: false, push: false, message: ABORT_MESSAGE },
            };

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

            async function runWorkflow(): Promise<void> {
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
                    once,
                });

                try {
                    await runWorkflowBody(runtime);
                } finally {
                    // The agent's scope ends once the workflow settled, before commit or discard.
                    await runtime.endScope();
                }
            }

            async function runWorkflowBody(runtime: ReturnType<typeof createWorkflowRuntime>): Promise<void> {
                try {
                    const returned = await workflow({
                        context,
                        lumpVariables,
                        projectRoot: workflowProjectRoot ?? projectRoot,
                        workspacePath,
                        signal: runtime.signal,
                        agent: runtime.agent,
                        shell: runtime.shell,
                        log: runtime.log,
                        once: runtime.once,
                    });
                    const normalized = normalizeWorkflowResult(returned);
                    contextRecord = {
                        outcome: normalized.push ? 'pushed' : 'notPushed',
                        result: normalized,
                    };
                    await settleWorkflow(normalized);
                } catch (error) {
                    if (isAbortError(error)) {
                        await settleWorkflow(contextRecord.result);
                        contextFailure = abortedFailure();
                        return;
                    }
                    const message = error instanceof Error ? error.message : String(error);
                    const result = { succeeded: false, push: false, message };
                    contextRecord = { outcome: 'failed', result };
                    await settleWorkflow(result);
                    contextFailure = {
                        success: false,
                        data: {
                            message,
                            reason: 'workflowThrew',
                        },
                    };
                }
            }

            // The discard target for push: false: a commit the workflow made itself goes too.
            let headBeforeContext: string | undefined;
            if (signal?.aborted) {
                contextFailure = abortedFailure();
            } else {
                const head = await execAsync('git rev-parse HEAD', { cwd: workspacePath });
                headBeforeContext = head.success ? head.data.stdout.trim() || undefined : undefined;
                await runWorkflow();
            }

            injectedGitAndWorkspaceFnsInput.contextResults.push({ context, ...contextRecord });

            if (contextFailure) {
                runFailure = contextFailure;
                break;
            }

            if (contextRecord.outcome === 'notPushed') {
                // push: false concerns only this context: discard its changes, go on.
                const discardOutcome = await runGitResultHook({
                    getResult: () => gitDiscardFn({
                        ...injectedGitAndWorkspaceFnsInput,
                        context,
                        ...(headBeforeContext ? { headBeforeContext } : {}),
                    }),
                    cwd: workspacePath,
                    logger,
                    execLabel: `git discard for context ${context.name}`,
                });
                if (discardOutcome.status === 'failed') {
                    const message =
                        `Failed to discard the changes of context ${context.name}: ${discardOutcome.detail}`;
                    logger.error(message);
                    runFailure = { success: false, data: { message, reason: 'gitDiscardFailed' } };
                    break;
                }
                continue;
            }

            const commitMessage = gitCommitMessageFn({ context, lumpVariables, baseBranch });
            const addCommitExecLabel = `git add+commit for context ${context.name}`;
            const addCommitOutcome = await runGitResultHook({
                getResult: () =>
                    gitAddCommitFn({
                        ...injectedGitAndWorkspaceFnsInput,
                        context,
                        commitMessage,
                    }),
                cwd: workspacePath,
                logger,
                execLabel: addCommitExecLabel,
            });
            if (addCommitOutcome.status === 'failed') {
                const message =
                    `Failed to add and commit for context ${context.name}: ${addCommitOutcome.detail}`;
                logger.error(message);
                runFailure = {
                    success: false,
                    data: {
                        message,
                        reason: 'gitAddCommitFailed',
                    },
                };
                break;
            }
        }

        const anyPushed = injectedGitAndWorkspaceFnsInput.contextResults
            .some(entry => entry.outcome === 'pushed');
        if (!runFailure && anyPushed) {
            const pushExecLabel = `git push on branch ${branchName}`;
            const pushOutcome = await runGitResultHook({
                getResult: () => gitPushFn(injectedGitAndWorkspaceFnsInput),
                cwd: workspacePath,
                logger,
                execLabel: pushExecLabel,
            });
            if (pushOutcome.status === 'failed') {
                logger.error(`Failed to ${pushExecLabel}: ${pushOutcome.detail}`);
            }
        }
    } finally {
        const teardownWorkspaceCommand = await teardownWorkspaceFn(injectedGitAndWorkspaceFnsInput);

        logger.verbose(`teardownWorkspaceCommand ${teardownWorkspaceCommand}`);

        if (teardownWorkspaceCommand) {
            const teardownWorkspaceCommandExec = await execAsync(teardownWorkspaceCommand, { cwd: workspacePath });
            logger.verbose(`teardownWorkspaceCommandExec ${JSON.stringify(teardownWorkspaceCommandExec)}`);
            if (!teardownWorkspaceCommandExec.success) {
                if (runFailure) {
                    logger.error(formatExecFailureMessage({
                        label: 'teardown workspace',
                        failure: teardownWorkspaceCommandExec,
                    }));
                } else {
                    runFailure = {
                        success: false,
                        data: {
                            message: `Failed to teardown the workspace: ${teardownWorkspaceCommandExec.data.message}`,
                            reason: 'workspaceTeardownFailed',
                        },
                    };
                }
            }
        }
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
