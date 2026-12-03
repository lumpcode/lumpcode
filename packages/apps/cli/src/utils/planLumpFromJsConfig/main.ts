import * as path from 'node:path';

import {
    collectStepsForContext,
    type CollectedStep,
    type Context,
    failure,
    type Failure,
    getCodeBasePaths,
    getToDoContextList,
    type Logger,
    success,
    type Success,
} from '@lumpcode/core';

import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { evaluateTooManyOpenBranchesSkip } from '../runLumpFromJsConfig/evaluateTooManyOpenBranchesSkip';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { makeLockedRefreshRemoteTrackingRefsFn } from '../makeLockedRefreshRemoteTrackingRefsFn';
import { lumpImportBasePath } from '../lumpDirPath';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolveEffectiveDiscoveryBranch } from '../resolveEffectiveDiscoveryBranch';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import { resolveProjectExecutionContext } from '../resolveProjectExecutionContext';

export type LumpPlanDepth = 'validate' | 'contexts' | 'prompts' | 'plan';

export type PlanLumpContextEntry = {
    name: string;
    variables: Context['variables'];
    options?: Context['options'];
};

export type PlanLumpOutput = {
    lumpName: string;
    valid: true;
    /** `workflow` when the lump defines `workflow`; otherwise `steps`. */
    run: 'workflow' | 'steps';
    /** Config warnings: steps deprecation on a steps lump, `registerCommands` on a workflow lump. */
    warnings?: string[];
    disabled: boolean;
    discoveryBranch: string;
    baseBranch: string;
    executionWorkspacePath: string;
    mode: string;
    workspaceStrategy: string;
    contexts?: PlanLumpContextEntry[];
    todoContextNames?: string[];
    promptsByContext?: Record<string, CollectedStep[]>;
    plan?: {
        skipped?: {
            reason: 'tooManyOpenBranches';
            reasonDetail: string;
            openBranchCount: number;
            maximumNumberOfConcurrentBranches: number;
        };
        branchName?: string;
        setupWorkspaceCommand?: string;
        workspacePath?: string;
        contextNames?: string[];
        teardownWorkspaceCommand?: string;
    };
};

export async function planLumpFromJsConfig(input: {
    lumpName: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    projectRoot: string;
    depth: LumpPlanDepth;
    todoOnly?: boolean;
    contextName?: string;
    discoveryBranchOpt?: string;
}): Promise<Success<PlanLumpOutput> | Failure<string>> {
    const {
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        projectRoot,
        depth,
        todoOnly,
        contextName,
        discoveryBranchOpt,
    } = input;

    const resolvedResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!resolvedResult.success) return resolvedResult;
    const localConfig = resolvedResult.data;

    const warnings: string[] = [];
    const logger = planLogger(warnings);

    const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
    if (!jsConfResult.success) return jsConfResult;
    const jsConfig = applyLumpConfigDefaults({
        jsConfig: jsConfResult.data,
        resolved: resolvedResult.data,
    });

    const disabledResult = await resolveLumpDisabled(jsConfig.disabled, {
        importBasePath: lumpImportBasePath({ localConfigFolderPath, lumpName }),
    });
    if (!disabledResult.success) return disabledResult;

    const discoveryResult = await resolveEffectiveDiscoveryBranch({
        discoveryBranchOpt,
        lumpName,
        localConfigFolderPath,
        localConfig,
        honorDiscoveryBranchOptInShared: true,
    });
    if (!discoveryResult.success) return discoveryResult;

    const execContextResult = await resolveProjectExecutionContext({
        sourceProjectRoot: projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
    });
    if (!execContextResult.success) return execContextResult;
    const {
        executionWorkspacePath,
        projectBaseBranch,
        mode,
        workspaceStrategy,
    } = execContextResult.data;

    const runLumpInputResult = await jsConfigToRunLumpInput({
        config: jsConfig,
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        projectBaseBranch,
        executionWorkspacePath,
        workspaceStrategy,
        localConfig,
        effectiveDiscoveryBranch: discoveryResult.data,
        skipPostWorkspaceHooks: true,
        stepsDeprecationWarning: 'always',
        logger,
    });
    if (!runLumpInputResult.success) return runLumpInputResult;

    const runLumpInput = runLumpInputResult.data;
    const baseBranch = runLumpInput.baseBranch;

    const baseOutput: PlanLumpOutput = {
        lumpName,
        valid: true,
        run: runLumpInput.workflow !== undefined ? 'workflow' : 'steps',
        ...(warnings.length > 0 ? { warnings } : {}),
        disabled: disabledResult.data.disabled,
        discoveryBranch: discoveryResult.data,
        baseBranch,
        executionWorkspacePath,
        mode,
        workspaceStrategy,
    };

    if (depth === 'validate') {
        return success(baseOutput);
    }

    const codeBasePathsResult = await getCodeBasePaths({ cwd: projectRoot });
    if (!codeBasePathsResult.success) {
        return failure(codeBasePathsResult.data.message);
    }

    const lumpVariables = runLumpInput.lumpVariables ?? {};
    let contexts = await runLumpInput.getContextListFn({
        codeBasePaths: codeBasePathsResult.data,
        lumpVariables,
    });
    const resolvedContextNames = new Set(contexts.map((c) => c.name));

    let todoContexts: typeof contexts | undefined;
    if (todoOnly || depth === 'plan') {
        const refreshRemoteTrackingRefsFn = makeLockedRefreshRemoteTrackingRefsFn({
            gitLock: {
                globalConfigFolderPath,
                gitCwd: projectRoot,
                lumpName,
                lockMode: 'wait',
            },
        });
        const todoResult = await getToDoContextList({
            getContextListFn: runLumpInput.getContextListFn,
            lumpVariables,
            projectRoot,
            baseBranch,
            gitCommitMessageFn: runLumpInput.gitCommitMessageFn!,
            refreshRemoteTrackingRefsFn,
        });
        if (!todoResult.success) {
            return failure(todoResult.data.message);
        }
        todoContexts = todoResult.data;
        baseOutput.todoContextNames = todoResult.data.map((c) => c.name);
        if (todoOnly) {
            const todoNames = new Set(todoContexts.map((c) => c.name));
            contexts = contexts.filter((c) => todoNames.has(c.name));
        }
    }

    if (contextName) {
        contexts = contexts.filter((c) => c.name === contextName);
        if (contexts.length === 0) {
            return failure(
                resolvedContextNames.has(contextName)
                    ? `Context "${contextName}" of lump "${lumpName}" is not toDo (it is branchPushed, finished, or waiting on dependsOnContexts). Drop --todoOnly to preview it anyway.`
                    : `Context "${contextName}" is not in the context list of lump "${lumpName}". Run lumpcode lump-plan ${lumpName} --contexts to list context names.`,
            );
        }
    }

    baseOutput.contexts = contexts.map((c) => ({
        name: c.name,
        variables: c.variables,
        ...(c.options && { options: c.options }),
    }));

    if (depth === 'contexts') {
        return success(baseOutput);
    }

    if (runLumpInput.workflow === undefined) {
        const workspacePathForPreview = runLumpInput.projectRoot;
        const promptsByContext: Record<string, CollectedStep[]> = {};

        for (let i = 0; i < contexts.length; i++) {
            const context = contexts[i];
            const steps = await collectStepsForContext({
                context,
                contextList: contexts,
                currentContextIndex: i,
                lumpVariables,
                steps: runLumpInput.steps ?? [],
                setupFn: runLumpInput.setupFn!,
                projectRoot: runLumpInput.projectRoot,
                workspacePath: workspacePathForPreview,
            });
            promptsByContext[context.name] = steps;
        }

        baseOutput.promptsByContext = promptsByContext;
    }

    if (depth === 'prompts') {
        return success(baseOutput);
    }

    // depth === 'plan'

    const tooManySkip = await evaluateTooManyOpenBranchesSkip({
        jsConfig,
        lumpName,
        executionWorkspacePath,
        mode,
    });
    if (tooManySkip) {
        baseOutput.plan = {
            skipped: {
                reason: tooManySkip.reason,
                openBranchCount: tooManySkip.openBranchCount,
                maximumNumberOfConcurrentBranches: tooManySkip.maximumNumberOfConcurrentBranches,
                reasonDetail:
                    `Lump "${lumpName}" has ${tooManySkip.openBranchCount} open branch(es), ` +
                    `which meets or exceeds maximumNumberOfConcurrentBranches ` +
                    `(${tooManySkip.maximumNumberOfConcurrentBranches}).`,
            },
        };
        return success(baseOutput);
    }

    const numberOfContextsPerBranch = runLumpInput.numberOfContextsPerBranch ?? 1;
    const planSource = (todoContexts ?? []).filter((context) =>
        contextName === undefined || context.name === contextName,
    );
    const batchContexts = planSource.slice(0, numberOfContextsPerBranch);

    if (batchContexts.length === 0) {
        baseOutput.plan = {
            contextNames: [],
            branchName: '',
        };
        return success(baseOutput);
    }

    const branchName = await runLumpInput.branchFn({
        contextList: batchContexts,
        contextRunStateList: [],
        lumpVariables,
    });

    const workspaceSetup = await runLumpInput.setupWorkspaceFn!({
        baseBranch,
        branchName,
        contextList: batchContexts,
        contextResults: [],
    });

    const teardownWorkspaceCommand = await runLumpInput.teardownWorkspaceFn!({
        baseBranch,
        branchName,
        contextList: batchContexts,
        workspacePath: workspaceSetup.workspacePath,
        contextResults: [],
    });

    baseOutput.plan = {
        branchName,
        setupWorkspaceCommand: workspaceSetup.command,
        workspacePath: workspaceSetup.workspacePath,
        contextNames: batchContexts.map((c) => c.name),
        teardownWorkspaceCommand,
    };

    return success(baseOutput);
}

function planLogger(warnings: string[]): Logger {
    const logger: Logger = {
        error: () => {},
        warn: (message) => {
            warnings.push(message);
        },
        info: () => {},
        verbose: () => {},
        child: () => logger,
    };
    return logger;
}
