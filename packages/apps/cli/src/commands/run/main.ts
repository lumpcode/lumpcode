import * as z from 'zod';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    applyLumpConfigDefaults,
    authoringVersionWarnings,
    commandFailure,
    commitSharedRunReview,
    createCliLogger,
    getJsConfigFromLumpName,
    installRunAbortHandlers,
    lumpAuthoringPackages,
    promptSharedRunReview,
    readProjectLocalConfig,
    resolveEffectiveDiscoveryBranch,
    retainLumpcodeLogs,
    runIndependentLumpExecution,
    runLumpFromJsConfigFailureMessage,
    runLumpFromLumpName,
    shouldPromptSharedRunReview,
    sweepSessions,
    writeAuthoringTypes,
    type RunIndependentLumpExecutionFn,
    type RunIndependentLumpExecutionOutput,
    type RunLumpFromLumpNameSuccess,
} from '../../utils';
import { execAsync, failure, success, type Logger } from '@lumpcode/core';
import { globalConfigFolderPath, localConfigFolderPath } from '../../constants';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        discoveryBranch: z
            .string()
            .optional()
            .describe('Discovery branch override (dedicated mode; must be listed in primaryBranches)'),
        contextName: z
            .string()
            .optional()
            .describe(
                'Run this context when it is toDo and its dependsOnContexts are finished. Ignores priority',
            ),
    }),
    arguments: z.object({
        lumpName: z.string().describe('The name of the lump to run'),
    }),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: RunLumpFromLumpNameSuccess | RunIndependentLumpExecutionOutput;
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Dedicated mode's flow (unit tests inject a fake). */
    runIndependentLumpExecution?: RunIndependentLumpExecutionFn;
    /** The session sweep before planning (unit tests inject a fake). */
    sweepSessions?: typeof sweepSessions;
}

/** Grace before a second interrupt is forced: the executor kills its calls and removes its worktree first. */
const DEDICATED_ABORT_GRACE_MS = 30_000;

async function retainLogs(input: {
    projectRoot: string;
    projectName: string;
    globalConfigFolderPath: string;
    maxAgeDays: number | undefined;
    logger: Logger;
}): Promise<void> {
    try {
        const retainResult = await retainLumpcodeLogs(input);
        if (!retainResult.success) {
            input.logger.warn(`log retention failed: ${retainResult.data}`);
        }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        input.logger.warn(`log retention failed: ${message}`);
    }
}

/** The session sweep before planning: it hands what it takes to a child; a failure never stops the run. */
async function sweepBeforePlanning(input: { injections: Injections; projectName: string; logger: Logger }): Promise<void> {
    const { projectRoot, globalConfigFolderPath } = input.injections;
    try {
        await (input.injections.sweepSessions ?? sweepSessions)({ projectRoot, globalConfigFolderPath, projectName: input.projectName, logger: input.logger });
    } catch (error: unknown) {
        input.logger.warn(`Session sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * Dedicated mode (decision 7): plans and executes one LumpExecution in this process, worker or
 * not. Branch discovery runs in a child, so this process loads no user code.
 */
async function runDedicated(input: {
    injections: Injections;
    lumpName: string;
    discoveryBranch?: string;
    contextName?: string;
    json: boolean;
    verbose: boolean;
    projectName: string;
    maxAgeDays: number | undefined;
}): Promise<ReturnType<ReturnType<typeof handlerMaker>>> {
    const { injections, lumpName, json } = input;
    const { projectRoot, globalConfigFolderPath } = injections;
    const runner = injections.runIndependentLumpExecution ?? runIndependentLumpExecution;
    const baseLogger = createCliLogger({ verbose: input.verbose, json });
    // `--json` keeps stdout for the result; warnings (config, authoring versions, from the
    // branch discovery child) still reach the operator on stderr.
    const logger: Logger = json
        ? { ...baseLogger, warn: (message) => void process.stderr.write(`[lumpcode] ${message}\n`), child: () => logger }
        : baseLogger;
    const abortController = new AbortController();
    const disposeAbortHandlers = installRunAbortHandlers({ abortController, logger, forceExitGraceMs: DEDICATED_ABORT_GRACE_MS });
    try {
        await retainLogs({ projectRoot, projectName: input.projectName, globalConfigFolderPath, maxAgeDays: input.maxAgeDays, logger });
        await sweepBeforePlanning({ injections, projectName: input.projectName, logger });
        const ran = await runner({
            lumpName,
            projectRoot,
            globalConfigFolderPath,
            logger,
            signal: abortController.signal,
            verbose: input.verbose,
            liveStepWrite: (text) => {
                process.stdout.write(text);
            },
            ...(input.discoveryBranch !== undefined ? { discoveryBranch: input.discoveryBranch } : {}),
            ...(input.contextName !== undefined ? { contextName: input.contextName } : {}),
        });
        if (!ran.success) return commandFailure(ran.data);
        const out = ran.data;
        if (out.kind === 'disabled') return success({ messages: [out.message], data: out });
        if (out.kind === 'nothingToDo') return success({ messages: [...out.notes, out.message], data: out });
        const { lumpExecution, result } = out;
        const summary = `LumpExecution ${lumpExecution.id} ${result.status}: lump ${lumpName}, ` +
            `contexts ${(result.ranContexts ?? lumpExecution.contextNames).join(', ') || '(none)'}` +
            `${result.branch ? `, branch ${result.branch}` : ''}${result.message ? ` (${result.message})` : ''}`;
        if (result.status === 'pushed') return success({ messages: [summary, 'SUCCESS: Lump run successfully'], data: out });
        if (result.status === 'nothingToDo') return success({ messages: [summary], data: out });
        // failed, cancelled (Ctrl-C, SIGTERM, SIGHUP), cancelledAfterPush, orphaned: non-zero exit.
        return failure({ messages: [summary], data: out });
    } finally {
        disposeAbortHandlers();
    }
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async input => {
    const lumpName = input.arguments.lumpName;
    const discoveryBranchOpt = input.options.discoveryBranch?.trim() || undefined;
    const contextName = input.options.contextName?.trim() || undefined;
    const { json, verbose: cliVerbose } = input.options;
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;

    // Editor types follow the CLI version even for operators who only use `run`.
    const typesResult = await writeAuthoringTypes({ projectRoot });

    const resolvedResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!resolvedResult.success) return commandFailure(resolvedResult.data);
    const localConfig = resolvedResult.data;

    if (localConfig.mode === 'dedicated') {
        if (!typesResult.success) createCliLogger({ json: !!json }).warn(`Editor types not written: ${typesResult.data}`);
        return runDedicated({
            injections,
            lumpName,
            ...(discoveryBranchOpt !== undefined ? { discoveryBranch: discoveryBranchOpt } : {}),
            ...(contextName !== undefined ? { contextName } : {}),
            json: !!json,
            verbose: !!cliVerbose || !!localConfig.verbose,
            projectName: localConfig.projectName,
            maxAgeDays: localConfig.logRetention?.maxAgeDays,
        });
    }

    // Shared mode: today's in-process run on the current tree.
    const jsConfForVerbose = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });

    const discoveryResult = await resolveEffectiveDiscoveryBranch({
        discoveryBranchOpt,
        lumpName,
        localConfigFolderPath,
        localConfig,
        warnSharedDiscoveryBranchIgnored: true,
    });
    if (!discoveryResult.success) return commandFailure(discoveryResult.data);

    const abortController = new AbortController();
    let disposeAbortHandlers: (() => void) | undefined;

    try {
        const effectiveForVerbose = jsConfForVerbose.success
            ? applyLumpConfigDefaults({
                  jsConfig: jsConfForVerbose.data,
                  resolved: resolvedResult.data,
              })
            : undefined;
        const logger = createCliLogger({
            verbose: !!cliVerbose || !!effectiveForVerbose?.verbose,
            json: !!json,
        });

        disposeAbortHandlers = installRunAbortHandlers({
            abortController,
            logger,
        });

        if (!typesResult.success) {
            logger.warn(`Editor types not written: ${typesResult.data}`);
        }
        for (const warning of authoringVersionWarnings(lumpAuthoringPackages({ localConfigFolderPath, lumpName }))) {
            // `--json` keeps stdout for the result; the warning still reaches the operator on stderr.
            if (json) process.stderr.write(`${warning}\n`);
            else logger.warn(warning);
        }

        await retainLogs({
            projectRoot,
            projectName: localConfig.projectName,
            globalConfigFolderPath,
            maxAgeDays: localConfig.logRetention?.maxAgeDays,
            logger,
        });
        await sweepBeforePlanning({ injections, projectName: localConfig.projectName, logger });

        const runLumpRes = await runLumpFromLumpName({
            lumpName,
            localConfigFolderPath,
            globalConfigFolderPath,
            sourceProjectRoot: projectRoot,
            logger,
            localConfig,
            discoveryBranchOpt,
            signal: abortController.signal,
            contextName,
            liveStepWrite: (text) => {
                process.stdout.write(text);
            },
        });
        if (!runLumpRes.success) {
            return commandFailure(runLumpFromJsConfigFailureMessage(runLumpRes.data));
        }
        if (runLumpRes.data.skipped) {
            const detail =
                runLumpRes.data.reason === 'disabled'
                    ? runLumpRes.data.reasonDetail
                    : runLumpRes.data.reasonDetail ?? runLumpRes.data.reason;
            return success({
                messages: [detail],
                data: runLumpRes.data,
            });
        }

        const runSuccess = runLumpRes.data;
        if (shouldPromptSharedRunReview({ mode: localConfig.mode, run: runSuccess })) {
            disposeAbortHandlers?.();
            disposeAbortHandlers = undefined;

            const porcelainResult = await execAsync('git status --porcelain', { cwd: projectRoot });
            const porcelainLines = porcelainResult.success
                ? porcelainResult.data.stdout.split('\n').filter((line) => line.length > 0)
                : [];
            const review = await promptSharedRunReview({
                stdin: process.stdin,
                stdout: process.stdout,
                json: !!json,
                porcelainLines,
                contextResults: runSuccess.result.contextResults ?? [],
            });
            if (review.data === 'commit') {
                const commitRes = await commitSharedRunReview({
                    cwd: projectRoot,
                    lumpName,
                    contextNames: runSuccess.result.contextNames,
                });
                if (!commitRes.success) {
                    return failure({
                        messages: [commitRes.data.message],
                        data: commitRes.data,
                    });
                }
                return success({
                    messages: [
                        `Committed LUMP markers for: ${runSuccess.result.contextNames.join(', ')}`,
                        'Contexts stay toDo until you push this branch. The next lumpcode run will pick them again.',
                        'SUCCESS: Lump run successfully',
                    ],
                    data: runSuccess,
                });
            }
        }
        return success({
            messages: ["SUCCESS: Lump run successfully"],
            data: runSuccess,
        });
    } finally {
        disposeAbortHandlers?.();
    }
}

export const command = {
    handlerMaker,
    name: 'run',
    description: 'Run a lump',
    inputSchema,
    defaultInjections: {
        projectRoot: process.cwd(),
        localConfigFolderPath,
        globalConfigFolderPath,
    },
} satisfies Command;
