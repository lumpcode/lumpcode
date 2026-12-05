import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { 
    RunLumpInput,
    BranchFn,
    CommandFn,
    Failure,
    GetContextListFn,
    GitAddCommitFn,
    GitPushFn,
    Logger,
    PostCommandExecFn,
    PromptFn,
    PromptFnInput,
    Step,
    Steps,
    SetupFn,
    Success,
    TeardownFn,
    Context,
    ContextList,
    WorkflowFn,
} from "@lumpcode/core";
import { execAsync, success, failure, pathExists, getCodeBasePaths } from "@lumpcode/core";
import { noopLogger } from '../noopLogger';
import { readJsonFile } from '../readJsonFile';
import { ensurePresetCommandsInstalled } from "../ensurePresetCommandsInstalled";
import { getCommandPath } from "../getCommandPath";
import { makeGetContextListFnFromTemplate } from "../makeGetContextListFnFromTemplate";

import type {
    BaseBranchFn,
    CommandModule,
    ContextMatchFn,
    ContextOptionsFn,
    GetContextListFn as AuthorGetContextListFn,
    ContextListJsonTemplate,
    ContextListJsonValue,
    LumpJsConfig,
    LumpJsConfigPostCommandExecFn,
    LumpJsConfigStep,
    CommandConfigPaths,
    PostSetupWorkspaceFn,
    PostTeardownWorkspaceFn,
} from "../../types";
import { composeLumpWorkspaceFns } from '../composeLumpWorkspaceFns';
import { isCommandFileRef } from '../lumpConfigPathRef';
import { isGitRefGlob } from '../isGitRefGlob';
import { makePromptFnFromTemplate } from '../makePromptFnFromTemplate';
import { makeGitCommitMessageFnFromLumpName } from '../makeGitCommitMessageFnFromLumpName';
import { resolveImportable } from '../resolveImportable';
import { resolveFnOrDefaultImport } from '../resolveFnOrDefaultImport';
import { resolvePromptTemplateString } from '../resolvePromptTemplateString';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { makeGatedGitFns } from '../makeGatedGitFns';
import { makeLockedRefreshRemoteTrackingRefsFn } from '../makeLockedRefreshRemoteTrackingRefsFn';
import { makeLumpWorkspaceFns } from '../makeLumpWorkspaceFns';
import type { Mode } from '../../types/Mode';
import type { WorkspaceStrategy } from '../../types/WorkspaceStrategy';
import type { LocalConfig } from '../../types/LocalConfig';
import { resolveLumpBaseBranch, resolveLumpDiscoveryBranch } from '../resolveLumpBranches';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { lumpBranchName } from '../lumpBranchName';
import { lumpImportBasePath } from '../lumpDirPath';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { createLiveStepOutput } from '../lumpTranscriptFilePath';
import type { LumpLine } from '../lumpLine';
import { normalizeSteps } from './normalizeSteps';
import { createCliAgent } from '../createCliAgent';

const WORKFLOW_OR_STEPS = 'Use workflow or steps/prompt, not both.';
const REGISTER_COMMANDS_WITH_WORKFLOW =
    'registerCommands is not needed with workflow; presets load on first use.';
export const STEPS_DEPRECATION_DOCS_URL = 'https://www.lumpcode.com/docs/author/workflows';

/** Lumps already warned about steps in this process, keyed by config folder and lump name. */
const warnedStepsLumps = new Set<string>();

/** Test-only: forget which lumps were warned about steps. */
export function resetStepsDeprecationWarnings(): void {
    warnedStepsLumps.clear();
}

export function stepsDeprecationMessage(lumpName: string): string {
    return `${lumpName}: steps are deprecated and will be removed in 0.12.0; write a workflow instead. ${STEPS_DEPRECATION_DOCS_URL}`;
}

/** CLI-only reporter: set / clear `contextName` on the active daemon lump line. */
export type DaemonRunTelemetry = {
    setContextName: (input: LumpLine & { contextName: string | null }) => void | Promise<void>;
};

export async function jsConfigToRunLumpInput({
    config,
    lumpName,
    localConfigFolderPath,
    globalConfigFolderPath,
    projectBaseBranch,
    executionWorkspacePath,
    workspaceStrategy = 'checkout',
    logger = noopLogger,
    localConfig,
    effectiveDiscoveryBranch: providedEffectiveDiscoveryBranch,
    gitLock,
    skipPostWorkspaceHooks = false,
    stepsDeprecationWarning = 'oncePerProcess',
    daemonRunTelemetry,
    liveStepWrite,
}: {
    config: LumpJsConfig;
    lumpName: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Resolved lump execution branch (from pre-flight) or primary branch from local.json. */
    projectBaseBranch: string;
    /** Execution workspace (git repo root) resolved by pre-flight. */
    executionWorkspacePath: string;
    workspaceStrategy?: WorkspaceStrategy;
    logger?: Logger;
    /** When set, resolves lump baseBranch via the full discovery/base fallback chain. */
    localConfig?: LocalConfig;
    /** Concrete discovery branch bound for author context source + baseBranch resolve. */
    effectiveDiscoveryBranch?: string;
    /**
     * When set, workspace setup/teardown use the common-dir lock.
     * Git add+commit/push use it unless the lump sets `skipCommitAndPush`.
     */
    gitLock?: GitCommonDirLockContext;
    /** Plan path: skip composing postSetup/postTeardown (no invoke, no command splice). */
    skipPostWorkspaceHooks?: boolean;
    /**
     * `oncePerProcess` (run, daemon): warn the first time this lump resolves to steps in the process.
     * `always` (lump-plan): every plan reports it.
     */
    stepsDeprecationWarning?: 'oncePerProcess' | 'always';
    /** Daemon tick only: report the active context on the in-flight lump line. */
    daemonRunTelemetry?: DaemonRunTelemetry;
    /** When set, step output is written here as it arrives. */
    liveStepWrite?: (text: string) => void;
}): Promise<Success<RunLumpInput> | Failure<string>> {
    const {
        baseBranch: lumpBaseBranchOverride,
        command: defaultCommand,
        timeoutMillis: configTimeoutMillis,
        contextListJson,
        contextMatchFn,
        contextOptionsFn,
        disabled,
        getContextListFn,
        keepHistory,
        maximumNumberOfConcurrentBranches,
        prompt,
        steps: jsSteps,
        registerCommands,
        setupFn: userSetupFn,
        teardownFn: userTeardownFn,
        postSetupWorkspaceFn: postSetupWorkspaceFnField,
        postSetupWorkspaceCommand,
        postTeardownWorkspaceFn: postTeardownWorkspaceFnField,
        postTeardownWorkspaceCommand,
        verbose: _configVerbose,
        skipCommitAndPush,
        workflow: rawWorkflow,
        ...rest
    } = config;

    if (postSetupWorkspaceFnField !== undefined && postSetupWorkspaceCommand !== undefined) {
        return failure('postSetupWorkspaceFn and postSetupWorkspaceCommand are mutually exclusive');
    }
    if (postTeardownWorkspaceFnField !== undefined && postTeardownWorkspaceCommand !== undefined) {
        return failure('postTeardownWorkspaceFn and postTeardownWorkspaceCommand are mutually exclusive');
    }

    const presetInstallResult = await ensurePresetCommandsInstalled({ globalConfigFolderPath });
    if (!presetInstallResult.success) return presetInstallResult;

    const projectRoot = path.dirname(localConfigFolderPath);
    const fnImportOptions = { importBasePath: lumpImportBasePath({ localConfigFolderPath, lumpName }) };

    const workflowResult = await resolveWorkflowField({
        rawWorkflow,
        prompt,
        steps: jsSteps,
        registerCommands,
        fnImportOptions,
        logger,
        lumpName,
        localConfigFolderPath,
        stepsDeprecationWarning,
    });
    if (!workflowResult.success) return workflowResult;
    const workflow = workflowResult.data;

    let concreteDiscovery: string;
    if (providedEffectiveDiscoveryBranch !== undefined) {
        concreteDiscovery = providedEffectiveDiscoveryBranch;
    } else if (localConfig) {
        try {
            concreteDiscovery = resolveLumpDiscoveryBranch({
                lumpConfig: config,
                primaryBranch: resolvePrimaryBranch(localConfig, logger),
                mode: localConfig.mode,
            });
        } catch (err) {
            return failure(err instanceof Error ? err.message : String(err));
        }
    } else if (
        typeof config.discoveryBranch === 'string' &&
        !isGitRefGlob(config.discoveryBranch)
    ) {
        concreteDiscovery = config.discoveryBranch;
    } else {
        concreteDiscovery = projectBaseBranch;
    }

    const getContextListFnResult = await resolveGetContextListFn({
        contextListJson,
        contextMatchFn,
        configBasePath: localConfigFolderPath,
        fnImportOptions,
        getContextListFn,
        contextOptionsFn,
        discoveryBranch: concreteDiscovery,
    });
    if (!getContextListFnResult.success) return getContextListFnResult;

    const authorGetContextListFn = getContextListFnResult.data;
    let cachedRawContexts: Context[] | undefined;
    const coreGetContextListFn: GetContextListFn = async (params) => {
        if (cachedRawContexts === undefined) {
            cachedRawContexts = await authorGetContextListFn(params);
        }
        return cachedRawContexts;
    };

    const needsRawContextsEarly =
        typeof lumpBaseBranchOverride === 'function' ||
        (typeof lumpBaseBranchOverride === 'string' ? false : lumpBaseBranchOverride !== undefined);

    let rawContextsForBaseBranch: Context[] = [];
    if (needsRawContextsEarly) {
        // Same scan getToDoContextList uses. Caching a list built from
        // codeBasePaths: [] pins the run to an empty context list.
        const codeBasePathsResult = await getCodeBasePaths({ cwd: projectRoot, logger });
        if (!codeBasePathsResult.success) {
            return failure(codeBasePathsResult.data.message);
        }
        rawContextsForBaseBranch = await coreGetContextListFn({
            codeBasePaths: codeBasePathsResult.data,
            lumpVariables: config.lumpVariables ?? {},
        });
    }

    const baseBranchResult = await resolveConcreteBaseBranch({
        lumpBaseBranchOverride,
        config,
        localConfig,
        logger,
        projectBaseBranch,
        concreteDiscovery,
        fnImportOptions,
        rawContexts: rawContextsForBaseBranch,
    });
    if (!baseBranchResult.success) return baseBranchResult;
    const baseBranch = baseBranchResult.data;

    const resolvedExecutionWorkspacePath = path.resolve(executionWorkspacePath);
    const mode = localConfig?.mode;
    let { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
        executionWorkspacePath: resolvedExecutionWorkspacePath, // TODO : why need path.resolve ?
        projectBaseBranch,
        lumpBaseBranch: baseBranch,
        workspaceStrategy,
        gitLock,
        mode,
    });

    if (!skipPostWorkspaceHooks) {
        const postSetupResult = await resolvePostWorkspaceHook<PostSetupWorkspaceFn>({
            fnField: postSetupWorkspaceFnField,
            commandField: postSetupWorkspaceCommand,
            fnImportOptions,
        });
        if (!postSetupResult.success) return postSetupResult;

        const postTeardownResult = await resolvePostWorkspaceHook<PostTeardownWorkspaceFn>({
            fnField: postTeardownWorkspaceFnField,
            commandField: postTeardownWorkspaceCommand,
            fnImportOptions,
        });
        if (!postTeardownResult.success) return postTeardownResult;

        ({ setupWorkspaceFn, teardownWorkspaceFn } = composeLumpWorkspaceFns({
            setupWorkspaceFn,
            teardownWorkspaceFn,
            postSetupWorkspaceFn: postSetupResult.data,
            postTeardownWorkspaceFn: postTeardownResult.data,
            executionWorkspacePath: resolvedExecutionWorkspacePath,
            workspaceStrategy,
            projectRoot,
            lumpVariables: config.lumpVariables ?? {},
        }));
    }

    const gitCommitMessageFn = makeGitCommitMessageFnFromLumpName(lumpName);
    const gatedGitFns = mode === 'shared' || skipCommitAndPush === true
        ? makeSharedNoopGitFns()
        : gitLock
            ? makeGatedGitFns({ gitLock })
            : undefined;
    const refreshRemoteTrackingRefsFn = gitLock
        ? makeLockedRefreshRemoteTrackingRefsFn({ gitLock })
        : undefined;

    const commandModules = new Map<string, CommandModule>();
    
    const configPaths: CommandConfigPaths = {
        localConfigFolderPath,
        globalConfigFolderPath,
        logger,
    };

    const commandTagsToPreRegister = [...new Set([
        ...(typeof defaultCommand === 'string' && !isCommandFileRef(defaultCommand)
            ? [defaultCommand]
            : []),
        ...(registerCommands ?? []),
    ])];
    if (commandTagsToPreRegister.length > 0) {
        const preRegResult = await preRegisterCommands({
            commandNames: commandTagsToPreRegister,
            commandModules,
            configPaths,
        });
        if (!preRegResult.success) return preRegResult;
    }

    let resolvedUserSetupFn: SetupFn | undefined;
    if (userSetupFn) {
        const setupResult = await resolveFnOrDefaultImport<SetupFn>(userSetupFn, fnImportOptions);
        if (!setupResult.success) return setupResult;
        resolvedUserSetupFn = setupResult.data;
    }

    let resolvedUserTeardownFn: TeardownFn | undefined;
    if (userTeardownFn) {
        const teardownResult = await resolveFnOrDefaultImport<TeardownFn>(userTeardownFn, fnImportOptions);
        if (!teardownResult.success) return teardownResult;
        resolvedUserTeardownFn = teardownResult.data;
    }

    let steps: Steps | undefined;
    if (workflow === undefined) {
        const stepsResult = await resolveSteps({
            prompt,
            jsSteps,
            defaultCommand,
            configTimeoutMillis,
            commandModules,
            configPaths,
            fnImportOptions,
        });
        if (!stepsResult.success) return stepsResult;
        steps = stepsResult.data;
    }

    const branchFnResult = await makeBranchFn({
        lumpName,
        mode,
        cwd: resolvedExecutionWorkspacePath,
    });
    if (!branchFnResult.success) return branchFnResult;

    const getKeepHistoryFilePathFn = resolveGetKeepHistoryFilePathFn({
        keepHistory,
        lumpName,
        projectRoot,
    });

    const { setupFn, teardownFn } = withDaemonContextTelemetry({
        setupFn: composeSetupFn({
            userSetupFn: resolvedUserSetupFn,
            commandModules,
            runCommandSetups: workflow === undefined,
        }),
        teardownFn: composeTeardownFn({ userTeardownFn: resolvedUserTeardownFn, commandModules }),
        daemonRunTelemetry,
        lumpName,
        effectiveDiscoveryBranch: providedEffectiveDiscoveryBranch,
    });

    const liveStep = liveStepWrite
        ? createLiveStepOutput({ lumpName, write: liveStepWrite, logger })
        : undefined;
    liveStep?.setCommandModules(commandModules);

    const retConf: RunLumpInput = {
        ...rest,
        baseBranch,
        projectRoot,
        branchFn: branchFnResult.data,
        getContextListFn: coreGetContextListFn,
        gitCommitMessageFn,
        ...(gatedGitFns ?? {}),
        ...(refreshRemoteTrackingRefsFn ? { refreshRemoteTrackingRefsFn } : {}),
        ...(steps !== undefined ? { steps } : {}),
        ...(workflow !== undefined ? {
            workflow,
            ...(configTimeoutMillis !== undefined ? { timeoutMillis: configTimeoutMillis } : {}),
            createAgent: createCliAgent({
                commandModules,
                defaultCommand,
                loadCommandModule: (commandName) => loadWorkflowCommandModule({
                    commandName,
                    commandModules,
                    configPaths,
                    importBasePath: fnImportOptions.importBasePath,
                }),
            }),
        } : {}),
        setupFn,
        teardownFn,
        setupWorkspaceFn,
        teardownWorkspaceFn,
        getKeepHistoryFilePathFn,
        logger,
        lumpName,
        ...(liveStep ? { onCommandOutput: liveStep.onCommandOutput } : {}),
    };

    return success(retConf);
}

async function resolveWorkflowField(input: {
    rawWorkflow: unknown;
    prompt: unknown;
    steps: unknown;
    registerCommands: unknown;
    fnImportOptions: { importBasePath: string };
    logger: Logger;
    lumpName: string;
    localConfigFolderPath: string;
    stepsDeprecationWarning: 'oncePerProcess' | 'always';
}): Promise<Success<WorkflowFn | undefined> | Failure<string>> {
    const { rawWorkflow, prompt, steps, registerCommands, fnImportOptions, logger } = input;
    if (rawWorkflow === undefined) {
        if (prompt !== undefined || steps !== undefined) {
            warnStepsDeprecated({
                logger,
                lumpName: input.lumpName,
                localConfigFolderPath: input.localConfigFolderPath,
                once: input.stepsDeprecationWarning === 'oncePerProcess',
            });
        }
        return success(undefined);
    }

    if (prompt !== undefined || steps !== undefined) {
        return failure(WORKFLOW_OR_STEPS);
    }

    let workflowFn: unknown = rawWorkflow;
    if (typeof rawWorkflow === 'string') {
        const imported = await resolveFnOrDefaultImport<WorkflowFn>(rawWorkflow, fnImportOptions);
        if (!imported.success) return imported;
        workflowFn = imported.data;
    }

    if (typeof workflowFn !== 'function') {
        const kind = workflowFn === null ? 'null' : typeof workflowFn;
        return failure(`workflow must be a function (got ${kind}).`);
    }

    if (registerCommands !== undefined) {
        logger.warn(REGISTER_COMMANDS_WITH_WORKFLOW);
    }

    return success(workflowFn as WorkflowFn);
}

/** Steps (`prompt`, `steps`, JSON configs, `…Steps` recipes) are deprecated: warn once per lump per process. */
function warnStepsDeprecated(input: {
    logger: Logger;
    lumpName: string;
    localConfigFolderPath: string;
    once: boolean;
}): void {
    if (input.once) {
        const key = `${input.localConfigFolderPath}\0${input.lumpName}`;
        if (warnedStepsLumps.has(key)) return;
        warnedStepsLumps.add(key);
    }
    input.logger.warn(stepsDeprecationMessage(input.lumpName));
}

async function resolveConcreteBaseBranch(input: {
    lumpBaseBranchOverride: LumpJsConfig['baseBranch'];
    config: LumpJsConfig;
    localConfig?: LocalConfig;
    logger: Logger;
    projectBaseBranch: string;
    concreteDiscovery: string;
    fnImportOptions: { importBasePath: string };
    rawContexts: Context[];
}): Promise<Success<string> | Failure<string>> {
    const {
        lumpBaseBranchOverride,
        config,
        localConfig,
        logger,
        projectBaseBranch,
        concreteDiscovery,
        fnImportOptions,
        rawContexts,
    } = input;

    if (lumpBaseBranchOverride === undefined) {
        if (localConfig) {
            return success(
                resolveLumpBaseBranch({
                    lumpConfig: {
                        discoveryBranch: config.discoveryBranch,
                        discoveryBranches: config.discoveryBranches,
                    },
                    primaryBranch: resolvePrimaryBranch(localConfig, logger),
                    mode: localConfig.mode,
                    effectiveDiscoveryBranch: concreteDiscovery,
                }),
            );
        }
        return success(concreteDiscovery);
    }

    if (typeof lumpBaseBranchOverride === 'string') {
        if (isGitRefGlob(lumpBaseBranchOverride)) {
            return failure(
                `baseBranch must be a concrete branch name, not a pattern (got "${lumpBaseBranchOverride}")`,
            );
        }
        return success(lumpBaseBranchOverride);
    }

    if (typeof lumpBaseBranchOverride === 'function') {
        const resolved = await lumpBaseBranchOverride({
            effectiveDiscoveryBranch: concreteDiscovery,
            contexts: rawContexts,
        });
        return checkBaseBranchFnResult(resolved);
    }

    // FilePath module
    const fnResult = await resolveFnOrDefaultImport<BaseBranchFn>(
        lumpBaseBranchOverride,
        fnImportOptions,
    );
    if (!fnResult.success) return fnResult;
    const resolved = await fnResult.data({
        effectiveDiscoveryBranch: concreteDiscovery,
        contexts: rawContexts,
    });
    return checkBaseBranchFnResult(resolved);
}

function checkBaseBranchFnResult(resolved: unknown): Success<string> | Failure<string> {
    if (typeof resolved !== 'string' || !resolved.trim() || isGitRefGlob(resolved)) {
        const got = typeof resolved === 'string' ? `"${resolved}"` : typeof resolved;
        return failure(
            `baseBranch function must return a non-empty concrete branch name, not a pattern (got ${got})`,
        );
    }
    return success(resolved.trim());
}

function resolveGetKeepHistoryFilePathFn({
    keepHistory,
    lumpName,
    projectRoot,
}: {
    keepHistory?: boolean;
    lumpName: string;
    projectRoot: string;
}): RunLumpInput['getKeepHistoryFilePathFn'] {
    if (!keepHistory) return () => undefined;
    return context => lumpHistoryFilePath({ projectRoot, lumpName, contextName: context.name });
}

function composeSetupFn({
    userSetupFn,
    commandModules,
    runCommandSetups = true,
}: {
    userSetupFn: SetupFn | undefined;
    commandModules: Map<string, CommandModule>;
    /** Workflow sessions run command setup on first use, where `sessionId` is kept. */
    runCommandSetups?: boolean;
}): SetupFn {
    return async (params) => {
        const userResult = await userSetupFn?.(params);
        const contextRunState = { ...userResult?.contextRunState };

        if (runCommandSetups) {
            for (const [cmdName, mod] of commandModules) {
                if (mod.setup) {
                    const cmdResult = await mod.setup(params);
                    contextRunState[`${cmdName}Setup`] = cmdResult?.contextRunState ?? {};
                }
            }
        }

        return { contextRunState };
    };
}

function composeTeardownFn({
    userTeardownFn,
    commandModules,
}: {
    userTeardownFn: TeardownFn | undefined;
    commandModules: Map<string, CommandModule>;
}): TeardownFn {
    return async (params) => {
        for (const [, mod] of commandModules) {
            if (mod.teardown) {
                await mod.teardown(params);
            }
        }
        await userTeardownFn?.(params);
    };
}

function withDaemonContextTelemetry({
    setupFn,
    teardownFn,
    daemonRunTelemetry,
    lumpName,
    effectiveDiscoveryBranch,
}: {
    setupFn: SetupFn;
    teardownFn: TeardownFn;
    daemonRunTelemetry: DaemonRunTelemetry | undefined;
    lumpName: string;
    effectiveDiscoveryBranch?: string;
}): { setupFn: SetupFn; teardownFn: TeardownFn } {
    if (daemonRunTelemetry === undefined) {
        return { setupFn, teardownFn };
    }
    const line: LumpLine = {
        lumpName,
        ...(effectiveDiscoveryBranch !== undefined ? { effectiveDiscoveryBranch } : {}),
    };
    const reportContextName = async (contextName: string | null) => {
        await daemonRunTelemetry.setContextName({ ...line, contextName });
    };
    return {
        setupFn: async (params) => {
            const contextName = params.contextList[params.currentContextIndex]?.name;
            if (contextName !== undefined) {
                await reportContextName(contextName);
            }
            return setupFn(params);
        },
        teardownFn: async (params) => {
            try {
                await teardownFn(params);
            } finally {
                await reportContextName(null);
            }
        },
    };
}

async function preRegisterCommands({
    commandNames,
    commandModules,
    configPaths,
}: {
    commandNames: string[];
    commandModules: Map<string, CommandModule>;
    configPaths: CommandConfigPaths;
}): Promise<Success<void> | Failure<string>> {
    const results = await Promise.all(commandNames.map(async (name) => {
        if (commandModules.has(name)) return success(undefined);
        return loadCommandModule({
            cacheKey: name,
            commandModules,
            importPath: await getCommandPath(name, configPaths),
        });
    }));
    const failed = results.find((r) => !r.success);
    if (failed && !failed.success) return failed;
    return success(undefined);
}

async function makeBranchFn(input: {
    lumpName: string;
    mode?: Mode;
    cwd: string;
}): Promise<Success<BranchFn> | Failure<string>> {
    if (input.mode === 'shared') {
        const headResult = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: input.cwd });
        if (!headResult.success) {
            return failure(headResult.data.message);
        }
        const branchName = headResult.data.stdout.trim();
        return success(async () => branchName);
    }
    return success(({ contextList }) => lumpBranchName({ lumpName: input.lumpName, contextList }));
}

function makeSharedNoopGitFns(): { gitAddCommitFn: GitAddCommitFn; gitPushFn: GitPushFn } {
    const noop = async () => success(undefined);
    return { gitAddCommitFn: noop, gitPushFn: noop };
}

async function resolveGetContextListFn({
    contextListJson,
    contextMatchFn,
    configBasePath,
    fnImportOptions,
    getContextListFn,
    contextOptionsFn,
    discoveryBranch,
}: {
    contextListJson: LumpJsConfig['contextListJson'];
    contextMatchFn: LumpJsConfig['contextMatchFn'];
    configBasePath: string;
    fnImportOptions: { importBasePath: string };
    getContextListFn: LumpJsConfig['getContextListFn'];
    contextOptionsFn: LumpJsConfig['contextOptionsFn'];
    discoveryBranch: string;
}): Promise<Success<GetContextListFn> | Failure<string>> {
    if (getContextListFn) {
        const authorResult = await resolveFnOrDefaultImport<AuthorGetContextListFn>(
            getContextListFn,
            fnImportOptions,
        );
        if (!authorResult.success) return authorResult;
        const authorFn = authorResult.data;
        return success(async ({ codeBasePaths, lumpVariables }) =>
            authorFn({ codeBasePaths, lumpVariables, discoveryBranch }),
        );
    }

    if (contextMatchFn) {
        const matchFnResult = await resolveFnOrDefaultImport<ContextMatchFn>(contextMatchFn, fnImportOptions);
        if (!matchFnResult.success) return matchFnResult;
        return success(createGetContextListFromMatchFn(matchFnResult.data, discoveryBranch));
    }

    if (contextListJson !== undefined) {
        let rawValue: unknown;
        if (typeof contextListJson === 'string') {
            const resolvedPath = path.resolve(configBasePath, contextListJson);
            const readResult = await readJsonFile<unknown>({ filePath: resolvedPath });
            if (!readResult.success) {
                return readResult;
            }
            rawValue = readResult.data;
        } else {
            rawValue = contextListJson;
        }
        const parsed = parseContextListJsonValue(rawValue);
        if (!parsed.success) {
            return parsed;
        }
        if (Array.isArray(parsed.data)) {
            const list = parsed.data;
            return success(async () => list);
        }
        let resolvedContextOptionsFn: ContextOptionsFn | undefined;
        if (contextOptionsFn) {
            const coResult = await resolveFnOrDefaultImport<ContextOptionsFn>(contextOptionsFn, fnImportOptions);
            if (!coResult.success) return coResult;
            resolvedContextOptionsFn = coResult.data;
        }
        const templateFn = makeGetContextListFnFromTemplate(
            parsed.data,
            undefined,
            resolvedContextOptionsFn,
        );
        return success(
            (params) => templateFn(params),
        );
    }

    return failure('Either getContextListFn, contextMatchFn, or contextListJson must be provided');
}

function createGetContextListFromMatchFn(
    matchFn: ContextMatchFn,
    discoveryBranch: string,
): GetContextListFn {
    return async ({ codeBasePaths, lumpVariables }) => {
        const contextsRecord: Record<string, Context> = {};
        for (const codeBasePath of codeBasePaths) {
            const match = await matchFn({
                codeBasePath,
                codeBasePaths,
                lumpVariables,
                discoveryBranch,
            });
            if (match) {
                const contextName = match.contextName;
                const currentContext = contextsRecord[contextName];
                contextsRecord[contextName] = {
                    ...currentContext,
                    name: contextName,
                    variables: {
                        ...currentContext?.variables,
                        [match.filePathVariableName]: codeBasePath.path,
                        ...match.moreContextVariables,
                    },
                    ...(match.contextOptions && { 
                        options: {
                            ...currentContext?.options,
                            ...match.contextOptions,
                        },
                    }),
                };
            }
        }
        return Object.values(contextsRecord);
    };
}

async function resolveSteps({
    prompt,
    jsSteps,
    defaultCommand,
    configTimeoutMillis,
    commandModules,
    configPaths,
    fnImportOptions,
    inRecursiveCall,
}: {
    prompt: LumpJsConfig['prompt'];
    jsSteps: LumpJsConfig['steps'];
    defaultCommand: LumpJsConfig['command'];
    configTimeoutMillis: LumpJsConfig['timeoutMillis'];
    commandModules: Map<string, CommandModule>;
    configPaths: CommandConfigPaths;
    fnImportOptions: { importBasePath: string };
    inRecursiveCall?: boolean;
}): Promise<Success<Steps> | Failure<string>> {
    const result: Steps = [];

    const normalizedSteps = normalizeSteps({ prompt, jsSteps });

    for (const item of normalizedSteps) {
        if (typeof item === 'function') {
            const fn = item;
            result.push(async (input: Omit<PromptFnInput, 'stepVariables'>): Promise<Steps> => {
                const resolved = await fn(input);
                if (resolved == null || (Array.isArray(resolved) && resolved.length === 0)) {
                    return [];
                }
                const subResult = await resolveSteps({
                    prompt: undefined,
                    jsSteps: resolved,
                    defaultCommand,
                    configTimeoutMillis,
                    commandModules,
                    configPaths,
                    fnImportOptions,
                    inRecursiveCall: true,
                });
                if (!subResult.success) throw new Error(subResult.data);
                return subResult.data;
            });
        } else if (item) {
            const normalizedItem =
                typeof item === 'string'
                    ? ({ promptTemplate: item } as LumpJsConfigStep)
                    : item;

            const resolved = await jsConfigStepToStep({
                item: normalizedItem,
                defaultCommand,
                configTimeoutMillis,
                commandModules,
                configPaths,
                fnImportOptions,
                inRecursiveCall,
            });
            if (!resolved.success) return resolved;
            result.push(resolved.data);
        }
    }

    if (result.length === 0) {
        return failure('At least one prompt or step must be provided');
    }

    return success(result);
}

async function jsConfigStepToStep({
    item,
    defaultCommand,
    configTimeoutMillis,
    commandModules,
    configPaths,
    fnImportOptions,
    inRecursiveCall,
}: {
    item: LumpJsConfigStep;
    defaultCommand: LumpJsConfig['command'];
    configTimeoutMillis: LumpJsConfig['timeoutMillis'];
    commandModules: Map<string, CommandModule>;
    configPaths: CommandConfigPaths;
    fnImportOptions: { importBasePath: string };
    inRecursiveCall?: boolean;
}): Promise<Success<Step> | Failure<string>> {
    const {
        promptTemplate,
        promptFn,
        command,
        postCommandExecFn,
        timeoutMillis: stepTimeoutMillis,
        ...rest
    } = item;

    const resolvedTimeoutMillis = stepTimeoutMillis ?? configTimeoutMillis;

    const promptFnResult = await resolvePromptFn({ promptFn, promptTemplate, fnImportOptions });
    if (!promptFnResult.success) return promptFnResult;

    const commandFnResult = await resolveCommandFn({
        command: command ?? defaultCommand,
        existingCommandFn: rest.commandFn,
        commandModules,
        configPaths,
        fnImportOptions,
        inRecursiveCall,
    });
    if (!commandFnResult.success) return commandFnResult;

    let authorPostCommandExecFn: LumpJsConfigPostCommandExecFn | undefined =
        typeof postCommandExecFn === 'function' ? postCommandExecFn : undefined;
    if (typeof postCommandExecFn === 'string') {
        const postCommandExecResult = await resolveFnOrDefaultImport<LumpJsConfigPostCommandExecFn>(
            postCommandExecFn,
            fnImportOptions,
        );
        if (!postCommandExecResult.success) return postCommandExecResult;
        authorPostCommandExecFn = postCommandExecResult.data;
    }

    let resolvedPostCommandExecFn: PostCommandExecFn | undefined;
    if (authorPostCommandExecFn) {
        const userFn = authorPostCommandExecFn;
        resolvedPostCommandExecFn = async (input) => {
            const returned = await userFn(input);
            if (returned == null || (Array.isArray(returned) && returned.length === 0)) {
                return;
            }
            const subResult = await resolveSteps({
                prompt: undefined,
                jsSteps: returned,
                defaultCommand,
                configTimeoutMillis,
                commandModules,
                configPaths,
                fnImportOptions,
                inRecursiveCall: true,
            });
            if (!subResult.success) throw new Error(subResult.data);
            return subResult.data;
        };
    }

    return success({
        ...rest,
        ...(promptFnResult.data !== undefined && { promptFn: promptFnResult.data }),
        commandFn: commandFnResult.data,
        ...(resolvedPostCommandExecFn !== undefined && { postCommandExecFn: resolvedPostCommandExecFn }),
        ...(resolvedTimeoutMillis !== undefined && { timeoutMillis: resolvedTimeoutMillis }),
    });
}

async function resolvePromptFn({
    promptFn,
    promptTemplate,
    fnImportOptions,
}: {
    promptFn: LumpJsConfigStep['promptFn'];
    promptTemplate: LumpJsConfigStep['promptTemplate'];
    fnImportOptions: { importBasePath: string };
}): Promise<Success<PromptFn | undefined> | Failure<string>> {
    if (promptFn) {
        return resolveFnOrDefaultImport<PromptFn>(promptFn, fnImportOptions);
    }

    if (promptTemplate !== undefined) {
        const templateResult = await resolvePromptTemplateString({
            value: promptTemplate,
            importBasePath: fnImportOptions.importBasePath,
        });
        if (!templateResult.success) return templateResult;
        const promptFn = makePromptFnFromTemplate(templateResult.data);
        return success(promptFn);
    }

    return success(undefined);
}

async function resolveCommandFn({
    command,
    existingCommandFn,
    commandModules,
    configPaths,
    fnImportOptions,
    inRecursiveCall,
}: {
    command: LumpJsConfigStep['command'] | undefined;
    existingCommandFn: CommandFn | undefined;
    commandModules: Map<string, CommandModule>;
    configPaths: CommandConfigPaths;
    fnImportOptions: { importBasePath: string };
    inRecursiveCall?: boolean;
}): Promise<Success<CommandFn> | Failure<string>> {
    if (existingCommandFn) return success(existingCommandFn);

    if (typeof command === 'function') return success(command);

    if (typeof command === 'string') {
        if (isCommandFileRef(command)) {
            if (!commandModules.has(command)) {
                const loadResult = await loadCommandModule({
                    cacheKey: command,
                    commandModules,
                    importPath: command,
                    importBasePath: fnImportOptions.importBasePath,
                });
                if (!loadResult.success) return loadResult;
            }
        } else if (!commandModules.has(command)) {
            if (inRecursiveCall) {
                throw new Error(`Command "${command}" is used by a step returned at run time but is not registered. Add it to registerCommands in the lump config: registerCommands: ['${command}'].`);
            }
            const commandPath = await getCommandPath(command, configPaths);
            const loadResult = await loadCommandModule({
                cacheKey: command,
                commandModules,
                importPath: commandPath,
            });
            if (!loadResult.success) return loadResult;
        }
        const resolved = commandModules.get(command)!;
        const fn: CommandFn = resolved.command;
        fn.commandName = command;
        return success(fn);
    }

    return failure('A step has no command to run. Set command on the step or at the top of the lump config, or set a default command in .lumpcode/project.json or .lumpcode/local.json.');
}

async function loadCommandModule({
    cacheKey,
    commandModules,
    importPath,
    importBasePath,
}: {
    cacheKey: string;
    commandModules: Map<string, CommandModule>;
    importPath: string;
    importBasePath?: string;
}): Promise<Success<void> | Failure<string>> {
    if (importBasePath) {
        const absolutePath = path.resolve(importBasePath, importPath);
        if (!(await pathExists(absolutePath))) {
            return failure(`Command module file not found: ${cacheKey}`);
        }
    }

    const mod = await resolveImportable<CommandModule>(
        importPath,
        null,
        importBasePath ? { importBasePath } : undefined,
    );
    if (!mod.success) return failure(`Failed to load command module '${cacheKey}': ${mod.data}`);
    const modData = mod.data;
    commandModules.set(cacheKey, {
        command: modData.command,
        setup: modData.setup,
        teardown: modData.teardown,
        ...(modData.presentOutput ? { presentOutput: modData.presentOutput } : {}),
        ...(modData.createSession ? { createSession: modData.createSession } : {}),
    });
    return success(undefined);
}

async function loadWorkflowCommandModule({
    commandName,
    commandModules,
    configPaths,
    importBasePath,
}: {
    commandName: string;
    commandModules: Map<string, CommandModule>;
    configPaths: CommandConfigPaths;
    importBasePath: string;
}): Promise<CommandModule> {
    const cached = commandModules.get(commandName);
    if (cached !== undefined) return cached;

    const fileRef = isCommandFileRef(commandName);
    const loaded = await loadCommandModule({
        cacheKey: commandName,
        commandModules,
        importPath: fileRef ? commandName : await getCommandPath(commandName, configPaths),
        ...(fileRef ? { importBasePath } : {}),
    });
    if (!loaded.success) throw new Error(loaded.data);

    const mod = commandModules.get(commandName);
    if (mod === undefined) throw new Error(`Command module not found: ${commandName}`);
    return mod;
}

async function resolvePostWorkspaceHook<T extends Function>({
    fnField,
    commandField,
    fnImportOptions,
}: {
    fnField: T | string | undefined;
    commandField: string | undefined;
    fnImportOptions: { importBasePath: string };
}): Promise<Success<T | undefined> | Failure<string>> {
    if (fnField !== undefined) {
        return resolveFnOrDefaultImport<T>(fnField, fnImportOptions);
    }
    if (commandField !== undefined) {
        const fromCommand = (async () => ({ command: commandField })) as unknown as T;
        return success(fromCommand);
    }
    return success(undefined);
}

const TEMPLATE_PLACEHOLDER_TOKEN = /\$\w+\{[^}]+\}|\{[^}]+\}/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseContextListJsonValue(
    value: unknown,
): Success<ContextListJsonValue> | Failure<string> {
    if (Array.isArray(value)) {
        return parseStaticContextList(value);
    }
    if (!isPlainObject(value)) {
        return failure(
            'contextListJson must be a ContextList array, a path-template object, or a file path',
        );
    }
    const template: ContextListJsonTemplate = {};
    for (const [key, raw] of Object.entries(value)) {
        if (typeof raw !== 'string') {
            return failure(`contextListJson template value for "${key}" must be a string`);
        }
        if (!TEMPLATE_PLACEHOLDER_TOKEN.test(raw)) {
            return failure(
                `contextListJson template value for "${key}" must contain a {PLACEHOLDER} or $modifier{…} token, or use a ContextList array`,
            );
        }
        template[key] = raw;
    }
    return success(template);
}

function parseStaticContextList(value: unknown[]): Success<ContextList> | Failure<string> {
    const list: ContextList = [];
    for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (!isPlainObject(item)) {
            return failure(`contextListJson[${i}] must be a Context object`);
        }
        const extraKeys = Object.keys(item).filter(
            (key) => key !== 'name' && key !== 'variables' && key !== 'options',
        );
        if (extraKeys.length > 0) {
            return failure(`contextListJson[${i}] has unknown keys: ${extraKeys.join(', ')}`);
        }
        if (typeof item.name !== 'string') {
            return failure(`contextListJson[${i}].name must be a string`);
        }
        if (!isPlainObject(item.variables)) {
            return failure(`contextListJson[${i}].variables must be an object`);
        }
        for (const [varKey, varValue] of Object.entries(item.variables)) {
            if (
                typeof varValue !== 'string'
                && typeof varValue !== 'number'
                && typeof varValue !== 'boolean'
            ) {
                return failure(
                    `contextListJson[${i}].variables.${varKey} must be a string, number, or boolean`,
                );
            }
        }
        let options: Context['options'];
        if (item.options !== undefined) {
            if (!isPlainObject(item.options)) {
                return failure(`contextListJson[${i}].options must be an object`);
            }
            const optionExtra = Object.keys(item.options).filter(
                (key) => key !== 'priority' && key !== 'dependsOnContexts',
            );
            if (optionExtra.length > 0) {
                return failure(
                    `contextListJson[${i}].options has unknown keys: ${optionExtra.join(', ')}`,
                );
            }
            if (item.options.priority !== undefined && typeof item.options.priority !== 'number') {
                return failure(`contextListJson[${i}].options.priority must be a number`);
            }
            if (item.options.dependsOnContexts !== undefined) {
                if (
                    !Array.isArray(item.options.dependsOnContexts)
                    || item.options.dependsOnContexts.some((dep) => typeof dep !== 'string')
                ) {
                    return failure(
                        `contextListJson[${i}].options.dependsOnContexts must be an array of strings`,
                    );
                }
            }
            options = {
                ...(item.options.priority !== undefined
                    ? { priority: item.options.priority }
                    : {}),
                ...(item.options.dependsOnContexts !== undefined
                    ? { dependsOnContexts: item.options.dependsOnContexts as string[] }
                    : {}),
            };
        }
        list.push({
            name: item.name,
            variables: item.variables as Context['variables'],
            ...(options ? { options } : {}),
        });
    }
    return success(list);
}
