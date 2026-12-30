import * as path from 'node:path';

import {
  type Context,
  type Failure,
  failure,
  getToDoContextList,
  isBranchName,
  isWorkspacePath,
  type JsonObject,
  type Logger,
  type RunLumpInput,
  sourceContexts,
  type Success,
  success,
} from '@lumpcode/core';

import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolveEffectiveDiscoveryBranch } from '../resolveEffectiveDiscoveryBranch';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { evaluateTooManyOpenBranchesSkip } from '../runLumpFromJsConfig/evaluateTooManyOpenBranchesSkip';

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
  /** Warnings logged while resolving the lump config (e.g. deprecated `projectBaseBranch`). */
  warnings?: string[];
  disabled: boolean;
  /** After project / local fill in `command`; absent when no layer sets anything. */
  agent?: PlanLumpAgent;
  discoveryBranch: string;
  baseBranch: string;
  executionWorkspacePath: string;
  mode: string;
  /** The lump sets `followup`. */
  followup: boolean;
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

type PlanInput = Parameters<typeof planLumpFromJsConfig>[0];

/** What the `contexts` and `plan` depths reuse from the `validate` depth. */
type ResolvedLump = {
  jsConfig: LumpJsConfig;
  runLumpInput: RunLumpInput;
  /** `runLumpInput.discoveryBranch`, else its `baseBranch`. */
  discoveryBranch: string;
  lumpVariables: NonNullable<RunLumpInput['lumpVariables']>;
  executionWorkspacePath: string;
  localConfig: ResolvedProjectLocalConfig;
};

/** Previews a lump at `depth`: `validate` resolves its config, `contexts` adds its contexts, `plan` its next batch. */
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
  const resolved = await resolveLump(input);
  if (!resolved.success) return resolved;
  const { output, lump } = resolved.data;
  if (input.depth === 'validate') return success(output);

  const selected = await selectContexts(input, lump);
  if (!selected.success) return selected;
  const { contexts, todoContexts } = selected.data;
  if (todoContexts) output.todoContextNames = todoContexts.map((c) => c.name);
  output.contexts = contexts.map((c) => ({
    name: c.name,
    variables: c.variables,
    ...(c.options && { options: c.options }),
  }));
  if (input.depth === 'contexts') return success(output);

  const plan = await planNextBatch(input, lump, todoContexts ?? []);
  if (!plan.success) return plan;
  output.plan = plan.data;
  return success(output);
}

/** The `validate` depth: the lump config with project / local defaults, its discovery branch and its run input. */
async function resolveLump(input: PlanInput): Promise<Success<{ output: PlanLumpOutput; lump: ResolvedLump }> | Failure<string>> {
  const { lumpName, localConfigFolderPath, globalConfigFolderPath, projectRoot, discoveryBranchOpt } = input;
  const resolvedResult = input.localConfig
    ? success(input.localConfig)
    : await readProjectLocalConfig({ localConfigFolderPath });
  if (!resolvedResult.success) return resolvedResult;
  const localConfig = resolvedResult.data;

  const warnings: string[] = [];
  const logger = planLogger(warnings);

  const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
  if (!jsConfResult.success) return failure([...warnings, jsConfResult.data].join('\n'));
  const jsConfig = applyLumpConfigDefaults({ jsConfig: jsConfResult.data, resolved: localConfig });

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

  const executionWorkspacePath = path.resolve(projectRoot);
  const { mode } = localConfig;
  const runLumpInputResult = await jsConfigToRunLumpInput({
    config: jsConfig,
    lumpName,
    localConfigFolderPath,
    globalConfigFolderPath,
    projectBaseBranch: resolvePrimaryBranch(localConfig),
    executionWorkspacePath,
    localConfig,
    effectiveDiscoveryBranch: discoveryResult.data,
    logger,
  });
  if (!runLumpInputResult.success) return runLumpInputResult;
  const runLumpInput = runLumpInputResult.data;

  return success<{ output: PlanLumpOutput; lump: ResolvedLump }>({
    output: {
      lumpName,
      valid: true,
      ...(warnings.length > 0 ? { warnings } : {}),
      disabled: disabledResult.data.disabled,
      ...planAgent(jsConfig.agent),
      discoveryBranch: discoveryResult.data,
      baseBranch: runLumpInput.baseBranch,
      executionWorkspacePath,
      mode,
      followup: typeof jsConfig.followup === 'function',
    },
    lump: {
      jsConfig,
      runLumpInput,
      discoveryBranch: runLumpInput.discoveryBranch ?? runLumpInput.baseBranch,
      lumpVariables: runLumpInput.lumpVariables ?? {},
      executionWorkspacePath,
      localConfig,
    },
  });
}

/**
 * The `contexts` depth: every sourced context, narrowed to the toDo ones with `todoOnly` and to
 * `contextName` when set. `todoContexts` is read with `todoOnly` and always at the `plan` depth.
 */
async function selectContexts(
  input: PlanInput,
  lump: ResolvedLump,
): Promise<Success<{ contexts: Context[]; todoContexts?: Context[] }> | Failure<string>> {
  const { lumpName, todoOnly, contextName } = input;
  let contexts: Context[];
  try {
    const sourced = await sourceContexts({
      contexts: lump.runLumpInput.contexts,
      projectRoot: input.projectRoot,
      discoveryBranch: lump.discoveryBranch,
      lumpVariables: lump.lumpVariables,
      trigger: 'run',
    });
    if (!sourced.success) return sourced;
    contexts = sourced.data;
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const sourcedNames = new Set(contexts.map((c) => c.name));

  let todoContexts: Context[] | undefined;
  if (todoOnly || input.depth === 'plan') {
    const todoResult = await readTodoContexts(input, lump);
    if (!todoResult.success) return todoResult;
    todoContexts = todoResult.data;
    if (todoOnly) {
      const todoNames = new Set(todoContexts.map((c) => c.name));
      contexts = contexts.filter((c) => todoNames.has(c.name));
    }
  }

  if (contextName === undefined) return success({ contexts, todoContexts });
  contexts = contexts.filter((c) => c.name === contextName);
  if (contexts.length > 0) return success({ contexts, todoContexts });
  return failure(
    sourcedNames.has(contextName)
      ? `Context "${contextName}" of lump "${lumpName}" is not toDo (it is branchPushed, finished, or waiting on dependsOnContexts). Drop --todoOnly to preview it anyway.`
      : `Context "${contextName}" is not in the context list of lump "${lumpName}". Run lumpcode lump-plan ${lumpName} --contexts to list context names.`,
  );
}

/** The lump's toDo contexts, read from the remote after refreshing its tracking refs. */
async function readTodoContexts(
  { lumpName, projectRoot, globalConfigFolderPath }: PlanInput,
  { runLumpInput, discoveryBranch, lumpVariables }: ResolvedLump,
): Promise<Success<Context[]> | Failure<string>> {
  const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait' as const };
  const todoResult = await getToDoContextList({
    contexts: runLumpInput.contexts,
    discoveryBranch,
    lumpVariables,
    projectRoot,
    baseBranch: runLumpInput.baseBranch,
    gitCommitMessageFn: runLumpInput.gitCommitMessageFn!,
    refreshRemoteTrackingRefsFn: () => refreshRemoteTrackingRefs({ projectRoot, gitLock }),
  });
  return todoResult.success ? todoResult : failure(todoResult.data.message);
}

/**
 * The `plan` depth: the next batch of toDo contexts (`contextName` only, when set), its work
 * branch and workspace commands, or why `lumpcode run` would skip the lump.
 */
async function planNextBatch(
  input: PlanInput,
  { jsConfig, runLumpInput, lumpVariables, executionWorkspacePath, localConfig }: ResolvedLump,
  todoContexts: Context[],
): Promise<Success<NonNullable<PlanLumpOutput['plan']>> | Failure<string>> {
  const { lumpName, contextName } = input;
  const tooManySkip = await evaluateTooManyOpenBranchesSkip({ jsConfig, lumpName, executionWorkspacePath, localConfig });
  if (tooManySkip) {
    const { reason, openBranchCount, maximumNumberOfConcurrentBranches } = tooManySkip;
    return success({
      skipped: {
        reason,
        openBranchCount,
        maximumNumberOfConcurrentBranches,
        reasonDetail:
          `Lump "${lumpName}" has ${openBranchCount} open branch(es), `
          + `which meets or exceeds maximumNumberOfConcurrentBranches `
          + `(${maximumNumberOfConcurrentBranches}).`,
      },
    });
  }

  const contextList = todoContexts
    .filter((context) => contextName === undefined || context.name === contextName)
    .slice(0, runLumpInput.numberOfContextsPerBranch ?? 1);
  if (contextList.length === 0) return success({ contextNames: [], branchName: '' });

  const { baseBranch } = runLumpInput;
  const branchName = await runLumpInput.branchFn({ contextList, lumpVariables });
  if (!isBranchName(baseBranch)) return failure(`Invalid baseBranch: ${JSON.stringify(baseBranch)}`);
  if (!isBranchName(branchName)) return failure(`Invalid branchName returned by branchFn: ${JSON.stringify(branchName)}`);

  const workspaceSetup = await runLumpInput.setupWorkspaceFn!({ baseBranch, branchName, contextList, contextResults: [] });
  const { workspacePath } = workspaceSetup;
  if (!isWorkspacePath(workspacePath)) {
    return failure(`Invalid workspacePath returned by setupWorkspaceFn: ${JSON.stringify(workspacePath)}`);
  }
  const teardownWorkspaceCommand = await runLumpInput.teardownWorkspaceFn!({ baseBranch, branchName, contextList, workspacePath, contextResults: [] });

  return success({
    branchName,
    setupWorkspaceCommand: workspaceSetup.command,
    workspacePath,
    contextNames: contextList.map((c) => c.name),
    teardownWorkspaceCommand,
  });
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
