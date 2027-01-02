import * as path from 'node:path';

import type {
  BranchName,
  Failure,
  Logger,
  LumpName,
  LumpTrigger,
  RunLumpInput,
  Success,
} from '@lumpcode/core';
import { success } from '@lumpcode/core';

import type {
  AgentCommandModule,
  CommandConfigPaths,
  LumpJsConfig,
} from '../../types';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { createCliAgent } from '../createCliAgent';
import { createCliGit } from '../createCliGit';
import { ensurePresetCommandsInstalled } from '../ensurePresetCommandsInstalled';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { createLiveStepOutput } from '../lumpTranscriptFilePath';
import { makeGitCommitMessageFnFromLumpName } from '../makeGitCommitMessageFnFromLumpName';
import { makeLumpWorkspaceFns } from '../makeLumpWorkspaceFns';
import { noopLogger } from '../noopLogger';
import { validateJsonSchema } from '../validateJsonSchema';
import { resolveConcreteDiscoveryBranch, resolveRunBaseBranch } from './branches';
import {
  loadWorkflowCommandModule,
  makeBranchFn,
  makeRunGitFns,
  preloadDefaultAgentCommand,
  resolveContextsField,
  resolveFinishField,
  resolveGetKeepHistoryFilePathFn,
  resolveProjectName,
  resolveWorkflowField,
  wrapWorkflowWithCommitMessage,
} from './helpers';

export async function jsConfigToRunLumpInput({
  config,
  lumpName,
  localConfigFolderPath,
  globalConfigFolderPath,
  projectBaseBranch,
  resolvedBaseBranch,
  executionWorkspacePath,
  trigger = 'run',
  branchSuffix,
  executionWorktreePath,
  mainWorktreePath,
  afterExecutionWorktreeSwitch,
  logger = noopLogger,
  localConfig,
  effectiveDiscoveryBranch,
  gitLock,
  liveStepWrite,
}: {
  config: LumpJsConfig;
  lumpName: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  /** Resolved lump execution branch (from pre-flight) or primary branch from local.json. */
  projectBaseBranch: string;
  /** Already-resolved concrete baseBranch (executor): skips dynamic `baseBranch()` and `contexts()` sourcing. */
  resolvedBaseBranch?: string;
  /** Execution workspace (git repo root) resolved by pre-flight. */
  executionWorkspacePath: string;
  /** What asked for the work; the author context sourcing receives it. Default `'run'`. */
  trigger?: LumpTrigger;
  /**
   * Fixed branch suffix for the LumpExecution: the work branch is `lump/<lump>/<branchSuffix>`
   * regardless of the context list. When omitted in dedicated mode, one context uses its name
   * and multiple contexts use 8 characters of a fresh LumpExecution id.
   */
  branchSuffix?: string;
  /** The executor's worktree (created, detached): setup switches it in place, teardown leaves it. */
  executionWorktreePath?: string;
  /** The main worktree, given to the workflow as `projectRoot` when the config loads from another tree. */
  mainWorktreePath?: string;
  /** Runs after the executor's switch, outside the git lock (second `refreshCommand`). */
  afterExecutionWorktreeSwitch?: () => Promise<void>;
  logger?: Logger;
  /** When set, resolves lump baseBranch via the full discovery/base fallback chain. */
  localConfig?: ResolvedProjectLocalConfig;
  /** Concrete discovery branch bound for author context source + baseBranch resolve. */
  effectiveDiscoveryBranch?: string;
  /** When set, workspace setup/teardown and git add+commit/push use the common-dir lock. */
  gitLock?: GitCommonDirLockContext;
  /** When set, step output is written here as it arrives. */
  liveStepWrite?: (text: string) => void;
}): Promise<Success<RunLumpInput> | Failure<string>> {
  const {
    baseBranch: _baseBranch,
    agent,
    timeoutMillis: configTimeoutMillis,
    finishTimeoutMillis: configFinishTimeoutMillis,
    contexts: contextsField,
    disabled: _disabled,
    keepHistory,
    maximumNumberOfConcurrentBranches: _maximumNumberOfConcurrentBranches,
    maxParallelRuns: _maxParallelRuns,
    verbose: _configVerbose,
    prepare: rawPrepare,
    workflow: rawWorkflow,
    finish: rawFinish,
    followup: _followup,
    commitMessage,
    ...rest
  } = config;

  const presetInstallResult = await ensurePresetCommandsInstalled({ globalConfigFolderPath });
  if (!presetInstallResult.success) return presetInstallResult;

  const projectRoot = path.dirname(localConfigFolderPath);

  const workflowResult = resolveWorkflowField(rawWorkflow);
  if (!workflowResult.success) return workflowResult;
  const rawWorkflowFn = workflowResult.data;

  const discoveryResult = resolveConcreteDiscoveryBranch({
    config,
    localConfig,
    logger,
    effectiveDiscoveryBranch,
    projectBaseBranch,
  });
  if (!discoveryResult.success) return discoveryResult;
  const concreteDiscovery = discoveryResult.data;

  const contextsResult = resolveContextsField(contextsField);
  if (!contextsResult.success) return contextsResult;
  const contexts = contextsResult.data;

  const baseBranchResult = await resolveRunBaseBranch({
    resolvedBaseBranch,
    config,
    localConfig,
    logger,
    concreteDiscovery,
    contexts,
    projectRoot,
    trigger,
  });
  if (!baseBranchResult.success) return baseBranchResult;
  const baseBranch = baseBranchResult.data;

  const resolvedExecutionWorkspacePath = path.resolve(executionWorkspacePath);
  const mode = localConfig?.mode;
  const { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
    executionWorkspacePath: resolvedExecutionWorkspacePath,
    gitLock,
    mode,
    ...(executionWorktreePath !== undefined ? { executionWorktreePath } : {}),
    ...(afterExecutionWorktreeSwitch ? { afterExecutionWorktreeSwitch } : {}),
  });

  const commandModules = new Map<string, AgentCommandModule>();
  const configPaths: CommandConfigPaths = { localConfigFolderPath, globalConfigFolderPath };
  const preloaded = await preloadDefaultAgentCommand({
    defaultCommand: agent?.command,
    commandModules,
    configPaths,
  });
  if (!preloaded.success) return preloaded;

  const branchFnResult = await makeBranchFn({
    lumpName,
    mode,
    cwd: resolvedExecutionWorkspacePath,
    branchSuffix,
    branchPrefix: localConfig?.branchPrefix,
  });
  if (!branchFnResult.success) return branchFnResult;

  const getKeepHistoryFilePathFn = resolveGetKeepHistoryFilePathFn({
    keepHistory,
    lumpName,
    projectRoot,
  });

  const liveStep = liveStepWrite
    ? createLiveStepOutput({ lumpName, write: liveStepWrite, logger })
    : undefined;
  liveStep?.setCommandModules(commandModules);

  const workflow = commitMessage
    ? wrapWorkflowWithCommitMessage({
        workflow: rawWorkflowFn,
        commitMessage,
        lumpName: lumpName as LumpName,
        baseBranch: baseBranch as BranchName,
        mode,
      })
    : rawWorkflowFn;
  const prepare = typeof rawPrepare === 'function' ? rawPrepare : undefined;
  const finish = resolveFinishField(rawFinish, mode);

  const retConf: RunLumpInput = {
    ...rest,
    trigger,
    baseBranch,
    projectRoot,
    ...(mainWorktreePath !== undefined ? { workflowProjectRoot: mainWorktreePath } : {}),
    branchFn: branchFnResult.data,
    contexts,
    discoveryBranch: concreteDiscovery,
    gitCommitMessageFn: makeGitCommitMessageFnFromLumpName(lumpName),
    ...makeRunGitFns({ mode, gitLock }),
    ...(prepare ? { prepare: prepare as RunLumpInput['prepare'] } : {}),
    workflow,
    ...(finish ? { finish: finish as RunLumpInput['finish'] } : {}),
    ...(configTimeoutMillis !== undefined ? { timeoutMillis: configTimeoutMillis } : {}),
    ...(configFinishTimeoutMillis !== undefined ? { finishTimeoutMillis: configFinishTimeoutMillis } : {}),
    createAgent: createCliAgent({
      commandModules,
      agent,
      globalConfigFolderPath,
      projectName: await resolveProjectName({ localConfig, localConfigFolderPath }),
      lumpName,
      baseBranch,
      discoveryBranch: concreteDiscovery,
      logger,
      loadCommandModule: (commandName) => loadWorkflowCommandModule({ commandName, commandModules, configPaths }),
    }),
    validateJsonSchema,
    createGit: (gitInput) => createCliGit({
      ...gitInput,
      ...(gitLock ? { gitLock } : {}),
      lumpName: lumpName as LumpName,
      ...(mode ? { mode } : {}),
      logger,
      role: 'workflow',
    }),
    setupWorkspaceFn,
    teardownWorkspaceFn,
    getKeepHistoryFilePathFn,
    logger,
    lumpName,
    ...(liveStep ? { onCommandOutput: liveStep.onCommandOutput } : {}),
  };

  return success(retConf);
}
