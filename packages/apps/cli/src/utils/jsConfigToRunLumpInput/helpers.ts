import type {
  BranchFn,
  Context,
  Contexts,
  ContextsFn,
  Failure,
  GitAddCommitFn,
  GitDiscardFn,
  GitPushFn,
  Logger,
  RunLumpInput,
  Success,
  WorkflowFn,
} from '@lumpcode/core';
import { execAsync, failure, isBranchName, pathExists, success } from '@lumpcode/core';

import type {
  AgentCommandModule,
  CommandConfigPaths,
  LumpJsConfig,
} from '../../types';
import type { LocalConfig } from '../../types/LocalConfig';
import type { Mode } from '../../types/Mode';
import { newLumpExecutionId } from '../executionQueue';
import { getCommandPath, removedPresetMessage } from '../getCommandPath';
import { isGitRefGlob } from '../isGitRefGlob';
import { lumpBranchName, lumpExecutionBranchSuffix } from '../lumpBranchName';
import { isCommandFileRef } from '../lumpConfigPathRef';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { readProjectJson } from '../readProjectJson';
import { rejectCommandLifecycleExports } from '../rejectCommandLifecycleExports';
import { resolveImportable } from '../resolveImportable';
import { resolveLumpBaseBranch } from '../resolveLumpBranches';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { AGENT_COMMAND_FILE_PATH, CONTEXTS_REQUIRED, WORKFLOW_REQUIRED } from '../validateLumpJsConfigFields';

export function resolveWorkflowField(workflowFn: unknown): Success<WorkflowFn> | Failure<string> {
  if (workflowFn === undefined) return failure(WORKFLOW_REQUIRED);
  if (typeof workflowFn !== 'function') {
    const kind = workflowFn === null ? 'null' : typeof workflowFn;
    return failure(`workflow must be a function (got ${kind}).`);
  }
  return success(workflowFn as WorkflowFn);
}

export async function resolveConcreteBaseBranch(input: {
  lumpBaseBranchOverride: LumpJsConfig['baseBranch'];
  config: LumpJsConfig;
  localConfig?: LocalConfig;
  logger: Logger;
  concreteDiscovery: string;
  rawContexts: Context[];
}): Promise<Success<string> | Failure<string>> {
  const {
    lumpBaseBranchOverride,
    config,
    localConfig,
    logger,
    concreteDiscovery,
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

  if (!isBranchName(concreteDiscovery)) {
    return failure(`effectiveDiscoveryBranch must be a concrete branch name (got "${concreteDiscovery}")`);
  }

  const resolved = await lumpBaseBranchOverride({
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

export function resolveGetKeepHistoryFilePathFn({
  keepHistory,
  lumpName,
  projectRoot,
}: {
  keepHistory?: boolean;
  lumpName: string;
  projectRoot: string;
}): RunLumpInput['getKeepHistoryFilePathFn'] {
  if (!keepHistory) return () => undefined;
  return (context) => lumpHistoryFilePath({ projectRoot, lumpName, contextName: context.name });
}

export async function makeBranchFn(input: {
  lumpName: string;
  mode?: Mode;
  cwd: string;
  branchSuffix?: string;
}): Promise<Success<BranchFn> | Failure<string>> {
  if (input.mode === 'shared') {
    const headResult = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: input.cwd });
    if (!headResult.success) {
      return failure(headResult.data.message);
    }
    const branchName = headResult.data.stdout.trim();
    return success(async () => branchName);
  }
  const { lumpName, branchSuffix } = input;
  if (branchSuffix !== undefined) {
    const branchName = lumpBranchName({ lumpName, branchSuffix });
    return success(() => branchName);
  }
  return success(({ contextList }) => lumpBranchName({
    lumpName,
    branchSuffix: lumpExecutionBranchSuffix({
      lumpExecutionId: newLumpExecutionId(),
      contextNames: contextList.map((context) => context.name),
    }),
  }));
}

/** Shared mode never commits, pushes or resets the developer's tree. */
export function makeSharedNoopGitFns(): { gitAddCommitFn: GitAddCommitFn; gitDiscardFn: GitDiscardFn; gitPushFn: GitPushFn } {
  const noop = async () => success(undefined);
  return { gitAddCommitFn: noop, gitDiscardFn: noop, gitPushFn: noop };
}

/** The author's `contexts`: a list as is, a function called once per RunLumpInput. */
export function resolveContextsField(contexts: unknown): Success<Contexts> | Failure<string> {
  if (contexts === undefined) return failure(CONTEXTS_REQUIRED);
  if (Array.isArray(contexts)) return success(contexts as Contexts);
  if (typeof contexts === 'function') return success(memoizeContextsFn(contexts as ContextsFn));
  const kind = contexts === null ? 'null' : typeof contexts;
  return failure(`contexts must be a list of contexts or a function (got ${kind}).`);
}

/** One author call per RunLumpInput (the plan and the baseBranch function source again). A throw is not kept. */
function memoizeContextsFn(fn: ContextsFn): ContextsFn {
  let cached: Promise<Context[]> | undefined;
  return (input) => {
    cached ??= (async () => fn(input))().catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
    return cached;
  };
}

async function loadCommandModule({
  cacheKey,
  commandModules,
  importPath,
}: {
  cacheKey: string;
  commandModules: Map<string, AgentCommandModule>;
  importPath: string;
}): Promise<Success<void> | Failure<string>> {
  // A removed preset tag names its replacement, unless a custom command module still answers to it.
  const removed = removedPresetMessage(cacheKey);
  if (removed !== undefined && !(await pathExists(importPath))) return failure(removed);
  const mod = await resolveImportable<AgentCommandModule>(importPath, null);
  if (!mod.success) return failure(`Failed to load command module '${cacheKey}': ${mod.data}`);
  const modData = mod.data;
  const rejected = rejectCommandLifecycleExports({ module: modData, name: cacheKey });
  if (!rejected.success) return rejected;
  commandModules.set(cacheKey, {
    command: modData.command,
    ...(modData.presentOutput ? { presentOutput: modData.presentOutput } : {}),
    ...(modData.createSession ? { createSession: modData.createSession } : {}),
    ...(modData.sessionExists ? { sessionExists: modData.sessionExists } : {}),
    ...(modData.deleteSession ? { deleteSession: modData.deleteSession } : {}),
  });
  return success(undefined);
}

export async function loadWorkflowCommandModule({
  commandName,
  commandModules,
  configPaths,
}: {
  commandName: string;
  commandModules: Map<string, AgentCommandModule>;
  configPaths: CommandConfigPaths;
}): Promise<AgentCommandModule> {
  const cached = commandModules.get(commandName);
  if (cached !== undefined) return cached;
  if (isCommandFileRef(commandName)) throw new Error(AGENT_COMMAND_FILE_PATH);

  const loaded = await loadCommandModule({
    cacheKey: commandName,
    commandModules,
    importPath: await getCommandPath(commandName, configPaths),
  });
  if (!loaded.success) throw new Error(loaded.data);

  const mod = commandModules.get(commandName);
  if (mod === undefined) throw new Error(`Command module not found: ${commandName}`);
  return mod;
}

/** The project of the session registry: the resolved local config's, else `project.json`'s; undefined: sessions run unrecorded. */
export async function resolveProjectName(input: {
  localConfig: LocalConfig | undefined;
  localConfigFolderPath: string;
}): Promise<string | undefined> {
  const fromLocal = (input.localConfig as { projectName?: unknown } | undefined)?.projectName;
  if (typeof fromLocal === 'string' && fromLocal.length > 0) return fromLocal;
  const projectJson = await readProjectJson({ localConfigFolderPath: input.localConfigFolderPath });
  return projectJson.success ? projectJson.data.projectName : undefined;
}

export function resolveFinishField(
  rawFinish: unknown,
  mode: Mode | undefined,
): RunLumpInput['finish'] {
  if (typeof rawFinish !== 'function') return undefined;
  const finish = rawFinish as NonNullable<RunLumpInput['finish']>;
  if (mode !== 'shared') return finish;
  return (finishInput) => finish({
    ...finishInput,
    branch: undefined,
    contexts: finishInput.contexts.map((entry) => ({ ...entry, pushed: false })),
  });
}

export function resolvePostWorkspaceHook<T extends (...args: never[]) => unknown>({
  fnField,
  commandField,
}: {
  fnField: T | undefined;
  commandField: string | undefined;
}): T | undefined {
  if (fnField !== undefined) return fnField;
  if (commandField !== undefined) return (async () => ({ command: commandField })) as unknown as T;
  return undefined;
}
