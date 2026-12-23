import * as path from 'node:path';

import type {
  Context,
  Failure,
  Logger,
  LumpName,
  LumpTrigger,
  RunLumpInput,
  Success,
} from '@lumpcode/core';
import { failure, sourceContexts, success } from '@lumpcode/core';

import type {
  AgentCommandModule,
  CommandConfigPaths,
  LumpJsConfig,
  PostTeardownWorkspaceFn,
} from '../../types';
import type { LocalConfig } from '../../types/LocalConfig';
import { composeLumpWorkspaceFns } from '../composeLumpWorkspaceFns';
import { createCliAgent } from '../createCliAgent';
import { createCliGit } from '../createCliGit';
import { ensurePresetCommandsInstalled } from '../ensurePresetCommandsInstalled';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { isGitRefGlob } from '../isGitRefGlob';
import { createLiveStepOutput } from '../lumpTranscriptFilePath';
import { makeGatedGitFns } from '../makeGatedGitFns';
import { makeGitCommitMessageFnFromLumpName } from '../makeGitCommitMessageFnFromLumpName';
import { makeLumpWorkspaceFns } from '../makeLumpWorkspaceFns';
import { noopLogger } from '../noopLogger';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { rejectCommandLifecycleExports } from '../rejectCommandLifecycleExports';
import { resolveLumpDiscoveryBranch } from '../resolveLumpBranches';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import {
  loadWorkflowCommandModule,
  makeBranchFn,
  makeSharedNoopGitFns,
  resolveConcreteBaseBranch,
  resolveContextsField,
  resolveFinishField,
  resolveGetKeepHistoryFilePathFn,
  resolvePostWorkspaceHook,
  resolveProjectName,
  resolveWorkflowField,
} from './helpers';

export async function jsConfigToRunLumpInput({
  config,
  lumpName,
  localConfigFolderPath,
  globalConfigFolderPath,
  projectBaseBranch,
  executionWorkspacePath,
  trigger = 'run',
  branchSuffix,
  executionWorktreePath,
  mainWorktreePath,
  afterExecutionWorktreeSwitch,
  logger = noopLogger,
  localConfig,
  effectiveDiscoveryBranch: providedEffectiveDiscoveryBranch,
  gitLock,
  skipPostWorkspaceHooks = false,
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
  /** What asked for the work; the author context sourcing receives it. Default `'run'`. */
  trigger?: LumpTrigger;
  /**
   * The LumpExecution's fixed suffix: the work branch is `lump/<lump>/<branchSuffix>` whatever
   * the context list. Omitted (legacy dedicated path): one context gives its name, several
   * give 8 characters of a fresh LumpExecution id.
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
  localConfig?: LocalConfig;
  /** Concrete discovery branch bound for author context source + baseBranch resolve. */
  effectiveDiscoveryBranch?: string;
  /** When set, workspace setup/teardown and git add+commit/push use the common-dir lock. */
  gitLock?: GitCommonDirLockContext;
  /** Plan path: skip composing postSetup/postTeardown (no invoke, no command splice). */
  skipPostWorkspaceHooks?: boolean;
  /** When set, step output is written here as it arrives. */
  liveStepWrite?: (text: string) => void;
}): Promise<Success<RunLumpInput> | Failure<string>> {
  const {
    baseBranch: lumpBaseBranchOverride,
    agent,
    timeoutMillis: configTimeoutMillis,
    finishTimeoutMillis: configFinishTimeoutMillis,
    contexts: contextsField,
    disabled: _disabled,
    keepHistory,
    maximumNumberOfConcurrentBranches: _maximumNumberOfConcurrentBranches,
    postTeardownWorkspaceFn: postTeardownWorkspaceFnField,
    postTeardownWorkspaceCommand,
    verbose: _configVerbose,
    prepare: rawPrepare,
    workflow: rawWorkflow,
    finish: rawFinish,
    followup: _followup,
    ...rest
  } = config;

  if (postTeardownWorkspaceFnField !== undefined && postTeardownWorkspaceCommand !== undefined) {
    return failure('postTeardownWorkspaceFn and postTeardownWorkspaceCommand are mutually exclusive');
  }

  const presetInstallResult = await ensurePresetCommandsInstalled({ globalConfigFolderPath });
  if (!presetInstallResult.success) return presetInstallResult;

  const projectRoot = path.dirname(localConfigFolderPath);

  const workflowResult = resolveWorkflowField(rawWorkflow);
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
    typeof config.discoveryBranch === 'string'
    && !isGitRefGlob(config.discoveryBranch)
  ) {
    concreteDiscovery = config.discoveryBranch;
  } else {
    concreteDiscovery = projectBaseBranch;
  }

  const contextsResult = resolveContextsField(contextsField);
  if (!contextsResult.success) return contextsResult;
  const contexts = contextsResult.data;

  let rawContextsForBaseBranch: Context[] = [];
  if (typeof lumpBaseBranchOverride === 'function') {
    try {
      const sourced = await sourceContexts({
        contexts,
        projectRoot,
        discoveryBranch: concreteDiscovery,
        lumpVariables: config.lumpVariables ?? {},
        trigger,
      });
      if (!sourced.success) return sourced;
      rawContextsForBaseBranch = sourced.data;
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  }

  const baseBranchResult = await resolveConcreteBaseBranch({
    lumpBaseBranchOverride,
    config,
    localConfig,
    logger,
    concreteDiscovery,
    rawContexts: rawContextsForBaseBranch,
  });
  if (!baseBranchResult.success) return baseBranchResult;
  const baseBranch = baseBranchResult.data;

  const resolvedExecutionWorkspacePath = path.resolve(executionWorkspacePath);
  const mode = localConfig?.mode;
  let { setupWorkspaceFn, teardownWorkspaceFn } = makeLumpWorkspaceFns({
    executionWorkspacePath: resolvedExecutionWorkspacePath,
    gitLock,
    mode,
    ...(executionWorktreePath !== undefined ? { executionWorktreePath } : {}),
    ...(afterExecutionWorktreeSwitch ? { afterExecutionWorktreeSwitch } : {}),
  });

  if (!skipPostWorkspaceHooks) {
    const postTeardownWorkspaceFn = resolvePostWorkspaceHook<PostTeardownWorkspaceFn>({
      fnField: postTeardownWorkspaceFnField as PostTeardownWorkspaceFn | undefined,
      commandField: postTeardownWorkspaceCommand,
    });

    ({ setupWorkspaceFn, teardownWorkspaceFn } = composeLumpWorkspaceFns({
      setupWorkspaceFn,
      teardownWorkspaceFn,
      postTeardownWorkspaceFn,
      executionWorkspacePath: resolvedExecutionWorkspacePath,
      projectRoot,
      lumpVariables: config.lumpVariables ?? {},
    }));
  }

  const gitCommitMessageFn = makeGitCommitMessageFnFromLumpName(lumpName);
  const gatedGitFns = mode === 'shared'
    ? makeSharedNoopGitFns()
    : gitLock
      ? makeGatedGitFns({ gitLock })
      : undefined;
  const refreshRemoteTrackingRefsFn: RunLumpInput['refreshRemoteTrackingRefsFn'] = gitLock
    ? ({ projectRoot: refreshRoot }) => refreshRemoteTrackingRefs({ projectRoot: refreshRoot, gitLock })
    : undefined;

  const commandModules = new Map<string, AgentCommandModule>();
  const configPaths: CommandConfigPaths = { localConfigFolderPath, globalConfigFolderPath };

  // Load the agent.command tag now, so a wrong tag fails at load (lump-plan, an executor)
  // rather than at the first agent call. Other commands still load on first use.
  const defaultCommand = agent?.command;
  if (typeof defaultCommand === 'string') {
    try {
      await loadWorkflowCommandModule({ commandName: defaultCommand, commandModules, configPaths });
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  } else if (typeof defaultCommand === 'object' && defaultCommand !== null) {
    const rejected = rejectCommandLifecycleExports({
      module: defaultCommand,
      name: defaultCommand.command?.commandName || 'command',
    });
    if (!rejected.success) return rejected;
  }

  const branchFnResult = await makeBranchFn({
    lumpName,
    mode,
    cwd: resolvedExecutionWorkspacePath,
    branchSuffix,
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
    gitCommitMessageFn,
    ...(gatedGitFns ?? {}),
    ...(refreshRemoteTrackingRefsFn ? { refreshRemoteTrackingRefsFn } : {}),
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
