import type {
  BranchFn,
  BranchName,
  Context,
  Contexts,
  ContextsFn,
  Failure,
  LumpName,
  RunLumpInput,
  Success,
  WorkflowFn,
} from '@lumpcode/core';
import { execAsync, failure, pathExists, success } from '@lumpcode/core';

import type {
  AgentCommandModule,
  CommandConfigPaths,
  LumpJsConfig,
} from '../../types';
import type { LocalConfig } from '../../types/LocalConfig';
import type { Mode } from '../../types/Mode';
import { newLumpExecutionId } from '../executionQueue';
import { getCommandPath, removedPresetMessage } from '../getCommandPath';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { lumpBranchName, lumpExecutionBranchSuffix } from '../lumpBranchName';
import { isCommandFileRef } from '../lumpConfigPathRef';
import { lumpHistoryFilePath } from '../lumpHistoryFilePath';
import { makeGatedGitFns } from '../makeGatedGitFns';
import { readProjectJson } from '../readProjectJson';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { rejectCommandLifecycleExports } from '../rejectCommandLifecycleExports';
import { resolveImportable } from '../resolveImportable';
import { AGENT_COMMAND_FILE_PATH, CONTEXTS_REQUIRED, WORKFLOW_REQUIRED } from '../validateLumpJsConfigFields';

export function resolveWorkflowField(workflowFn: unknown): Success<WorkflowFn> | Failure<string> {
  if (workflowFn === undefined) return failure(WORKFLOW_REQUIRED);
  if (typeof workflowFn !== 'function') {
    const kind = workflowFn === null ? 'null' : typeof workflowFn;
    return failure(`workflow must be a function (got ${kind}).`);
  }
  return success(workflowFn as WorkflowFn);
}

/**
 * Fills `WorkflowResult.commitMessage` from the lump's `commitMessage` when the workflow returned none.
 * Dedicated mode skips `push: false` (never committed); shared `[c]` commits those contexts too.
 */
export function wrapWorkflowWithCommitMessage(input: {
  workflow: WorkflowFn;
  commitMessage: NonNullable<LumpJsConfig['commitMessage']>;
  lumpName: LumpName;
  baseBranch: BranchName;
  mode: Mode | undefined;
}): WorkflowFn {
  const { workflow, commitMessage, lumpName, baseBranch, mode } = input;
  return async (workflowInput) => {
    const returned = (await workflow(workflowInput)) ?? {};
    if (returned.commitMessage?.trim()) return returned;
    const { commitMessage: _blank, ...rest } = returned;
    const result = { ...rest, succeeded: rest.succeeded ?? true, push: rest.push ?? true };
    if (mode !== 'shared' && !result.push) return result;
    const { context, lumpVariables } = workflowInput;
    const resolved = commitMessage({ lumpName, context, lumpVariables, baseBranch, result }).trim();
    return resolved ? { ...result, commitMessage: resolved } : result;
  };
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
  /** Work-branch namespace (default `lump/`). */
  branchPrefix?: string | undefined;
}): Promise<Success<BranchFn> | Failure<string>> {
  if (input.mode === 'shared') {
    const headResult = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: input.cwd });
    if (!headResult.success) {
      return failure(headResult.data.message);
    }
    const branchName = headResult.data.stdout.trim();
    return success(async () => branchName);
  }
  const { lumpName, branchSuffix, branchPrefix } = input;
  if (branchSuffix !== undefined) {
    const branchName = lumpBranchName({ lumpName, branchSuffix, branchPrefix });
    return success(() => branchName);
  }
  return success(({ contextList }) => lumpBranchName({
    lumpName,
    branchPrefix,
    branchSuffix: lumpExecutionBranchSuffix({
      lumpExecutionId: newLumpExecutionId(),
      contextNames: contextList.map((context) => context.name),
    }),
  }));
}

type RunGitFns = Partial<Pick<
  RunLumpInput,
  'gitAddCommitFn' | 'gitDiscardFn' | 'gitPushFn' | 'refreshRemoteTrackingRefsFn'
>>;

/**
 * The run's git overrides. Shared mode never commits, pushes or resets the developer's tree;
 * otherwise a git lock gates add+commit, discard, push and remote-tracking refreshes.
 * Without either, core runs git directly.
 */
export function makeRunGitFns({
  mode,
  gitLock,
}: {
  mode?: Mode;
  gitLock?: GitCommonDirLockContext;
}): RunGitFns {
  const refreshFns: RunGitFns = gitLock
    ? { refreshRemoteTrackingRefsFn: ({ projectRoot }) => refreshRemoteTrackingRefs({ projectRoot, gitLock }) }
    : {};
  if (mode === 'shared') {
    const noop = async () => success(undefined);
    return { gitAddCommitFn: noop, gitDiscardFn: noop, gitPushFn: noop, ...refreshFns };
  }
  if (gitLock) return { ...makeGatedGitFns({ gitLock }), ...refreshFns };
  return {};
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
    ...(modData.extractAnswer ? { extractAnswer: modData.extractAnswer } : {}),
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

/**
 * Loads the `agent.command` tag now, so a wrong tag fails at load (lump-plan, an executor)
 * rather than at the first agent call; an inline command module is checked the same way.
 * Other commands still load on first use.
 */
export async function preloadDefaultAgentCommand({
  defaultCommand,
  commandModules,
  configPaths,
}: {
  defaultCommand: NonNullable<LumpJsConfig['agent']>['command'] | undefined;
  commandModules: Map<string, AgentCommandModule>;
  configPaths: CommandConfigPaths;
}): Promise<Success<void> | Failure<string>> {
  if (typeof defaultCommand === 'string') {
    try {
      await loadWorkflowCommandModule({ commandName: defaultCommand, commandModules, configPaths });
      return success(undefined);
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  }
  if (typeof defaultCommand === 'object' && defaultCommand !== null) {
    return rejectCommandLifecycleExports({
      module: defaultCommand,
      name: defaultCommand.command?.commandName || 'command',
    });
  }
  return success(undefined);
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
