import * as path from 'node:path';

import {
    type Context,
    failure,
    type JsonObject,
    type Failure,
    getToDoContextList,
    type Logger,
    sourceContexts,
    success,
    type Success,
} from '@lumpcode/core';

import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { evaluateTooManyOpenBranchesSkip } from '../runLumpFromJsConfig/evaluateTooManyOpenBranchesSkip';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolveEffectiveDiscoveryBranch } from '../resolveEffectiveDiscoveryBranch';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import { resolveProjectExecutionContext } from '../resolveProjectExecutionContext';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';

export type LumpPlanDepth = 'validate' | 'contexts' | 'plan';

export type PlanLumpContextEntry = {
    name: string;
    variables: Context['variables'];
    options?: Context['options'];
};

/** The resolved agent: `command` for a tag, `module: true` for an imported module. */
export type PlanLumpAgent = {
    command?: string;
    module?: true;
    model?: string;
    extraArgs?: string[];
    options?: JsonObject;
};

export type PlanLumpOutput = {
    lumpName: string;
    valid: true;
    /** Config warnings: removed fields (`steps`, `prompt`, `registerCommands`) the lump still sets. */
    warnings?: string[];
    disabled: boolean;
    /** After project / local fill in `command`; absent when no layer sets anything. */
    agent?: PlanLumpAgent;
    discoveryBranch: string;
    baseBranch: string;
    executionWorkspacePath: string;
    mode: string;
    contexts?: PlanLumpContextEntry[];
    todoContextNames?: string[];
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
    /**
     * The resolved project and local config, when the caller read it (the branch discovery
     * child on a discovery worktree slot, which has no `local.json`). Default: read from
     * `localConfigFolderPath`.
     */
    localConfig?: ResolvedProjectLocalConfig;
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

    const resolvedResult = input.localConfig
        ? success(input.localConfig)
        : await readProjectLocalConfig({ localConfigFolderPath });
    if (!resolvedResult.success) return resolvedResult;
    const localConfig = resolvedResult.data;

    const warnings: string[] = [];
    const logger = planLogger(warnings);

    const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
    if (!jsConfResult.success) return failure([...warnings, jsConfResult.data].join('\n'));
    const jsConfig = applyLumpConfigDefaults({
        jsConfig: jsConfResult.data,
        resolved: resolvedResult.data,
    });

    const disabledResult = await resolveLumpDisabled(jsConfig.disabled);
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
        ...(input.localConfig ? { localConfig: input.localConfig } : {}),
    });
    if (!execContextResult.success) return execContextResult;
    const {
        executionWorkspacePath,
        projectBaseBranch,
        mode,
    } = execContextResult.data;

    const runLumpInputResult = await jsConfigToRunLumpInput({
        config: jsConfig,
        lumpName,
        localConfigFolderPath,
        globalConfigFolderPath,
        projectBaseBranch,
        executionWorkspacePath,
        localConfig,
        effectiveDiscoveryBranch: discoveryResult.data,
        skipPostWorkspaceHooks: true,
        logger,
    });
    if (!runLumpInputResult.success) return runLumpInputResult;

    const runLumpInput = runLumpInputResult.data;
    const baseBranch = runLumpInput.baseBranch;

    const baseOutput: PlanLumpOutput = {
        lumpName,
        valid: true,
        ...(warnings.length > 0 ? { warnings } : {}),
        disabled: disabledResult.data.disabled,
        ...planAgent(jsConfig.agent),
        discoveryBranch: discoveryResult.data,
        baseBranch,
        executionWorkspacePath,
        mode,
    };

    if (depth === 'validate') {
        return success(baseOutput);
    }

    const lumpVariables = runLumpInput.lumpVariables ?? {};
    const discoveryBranch = runLumpInput.discoveryBranch ?? baseBranch;
    let contexts: Context[];
    try {
        const sourced = await sourceContexts({
            contexts: runLumpInput.contexts,
            projectRoot,
            discoveryBranch,
            lumpVariables,
            trigger: 'run',
        });
        if (!sourced.success) return sourced;
        contexts = sourced.data;
    } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
    }
    const resolvedContextNames = new Set(contexts.map((c) => c.name));

    let todoContexts: typeof contexts | undefined;
    if (todoOnly || depth === 'plan') {
        const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait' as const };
        const refreshRemoteTrackingRefsFn = () => refreshRemoteTrackingRefs({ projectRoot, gitLock });
        const todoResult = await getToDoContextList({
            contexts: runLumpInput.contexts,
            discoveryBranch,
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

function planAgent(agent: LumpJsConfig['agent']): { agent?: PlanLumpAgent } {
    if (agent === undefined) return {};
    const { command, model, extraArgs, options } = agent;
    const plan: PlanLumpAgent = {
        ...(typeof command === 'string' ? { command } : {}),
        ...(typeof command === 'object' && command !== null ? { module: true as const } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(extraArgs !== undefined ? { extraArgs: [...extraArgs] } : {}),
        ...(options !== undefined ? { options: structuredClone(options) as JsonObject } : {}),
    };
    return Object.keys(plan).length > 0 ? { agent: plan } : {};
}
