import {
  type BranchName,
  type FollowupContext,
  type FollowupInput,
  type Logger,
  type LumpName,
  type ProjectRoot,
  type Shell,
  type WorkspacePath,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import { createCliGit } from '../createCliGit';
import type { OnCloseHandler } from '../followupHost/close';
import type { FollowupCloseReason, FollowupRecord, FollowupRegistry } from '../followupRegistry';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { createLiveStepOutput } from '../lumpTranscriptFilePath';
import { createBranchCheck } from './branch';
import { createFollowupRuntimes, followupContexts } from './contexts';
import { transcribeGit } from './git';
import { createFollowupLock } from './lock';
import { createFollowupOnce, createFollowupState } from './persist';

export type CreateFollowupInputInput = {
  record: FollowupRecord;
  registry: FollowupRegistry;
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  /** The loaded lump config (`agent`, `writeTranscripts`, `verbose`). */
  jsConfig: LumpJsConfig;
  /** The lump's default command, preloaded from the discovery slot. */
  defaultCommandModule?: AgentCommandModule;
  logger: Logger;
  /** The host's abort signal: every `agent` / `shell` call stops with it. */
  signal: AbortSignal;
  /** The host's close-phase scope list: ephemeral agent scopes end when the followup closes. */
  scopeEnds: Array<() => unknown>;
  /** Starts the host's close sequence; called outside `lock()`'s async context. */
  scheduleClose: () => void;
  /** Transcript writer, wrapped in `createLiveStepOutput`; undefined when `writeTranscripts` is false. */
  liveStepWrite?: (chunk: string) => void;
};

export type CreatedFollowupInput = {
  /** The `FollowupInput` handed to `followup`. */
  input: FollowupInput;
  /** Marks the followup closed: new top-level `lock()` entries are refused. */
  markClosed(): void;
  /** Resolves once the active `lock()` sections and in-flight `agent` / `shell` calls ended. */
  drain(): Promise<void>;
  /** The `onClose` handlers, in registration order. */
  onClose: readonly OnCloseHandler[];
};

/** Builds the `FollowupInput` of one followup host: git through `createCliGit`, persistence through `followupRegistry`. */
export function createFollowupInput(input: CreateFollowupInputInput): CreatedFollowupInput {
  const { record, registry, logger } = input;
  const id = record.id;
  const projectRoot = input.projectRoot as ProjectRoot;
  const workspacePath = record.workspacePath as WorkspacePath;
  const gitLock: GitCommonDirLockContext = {
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    gitCwd: projectRoot,
    lumpName: record.lumpName,
    lockMode: 'wait',
    logger,
  };
  const mutex = createFollowupLock();
  const onClose: OnCloseHandler[] = [];
  let scheduled = false;

  async function requestClose(reason: FollowupCloseReason): Promise<void> {
    mutex.markClosed();
    await registry.update(id, (current) => (current.closeRequest ? current : { ...current, closeRequest: { reason, requestedAt: new Date().toISOString() } }));
    if (scheduled) return;
    scheduled = true;
    mutex.exit(input.scheduleClose);
  }

  /** No network: the local flag, else the record's `closeRequest` (a gone record counts as closed). */
  const isClosedLocal = async () => {
    if (mutex.isClosed()) return true;
    const current = await registry.read(id);
    return current === undefined || current.closeRequest !== undefined;
  };
  const branchCheck = createBranchCheck({ record, projectRoot, gitLock, logger, isClosedLocal, requestClose });

  const liveStep = input.liveStepWrite ? createLiveStepOutput({ lumpName: record.lumpName, write: input.liveStepWrite, logger }) : undefined;
  const commandModules = new Map<string, AgentCommandModule>();
  liveStep?.setCommandModules(commandModules);
  const { contexts: entries, shellRuntime } = createFollowupRuntimes({
    record,
    projectRoot,
    workspacePath,
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    jsConfig: input.jsConfig,
    ...(input.defaultCommandModule ? { defaultCommandModule: input.defaultCommandModule } : {}),
    logger,
    signal: input.signal,
    scopeEnds: input.scopeEnds,
    ...(liveStep ? { onCommandOutput: liveStep.onCommandOutput } : {}),
    commandModules,
    track: mutex.track,
  });
  const shell: Shell = (command, options) => mutex.track(shellRuntime.shell(command, options));
  const log = (message: string) => {
    logger.verbose(message);
    liveStep?.onCommandOutput({ kind: 'log', contextName: 'followup', message });
  };
  const git = createCliGit<FollowupContext>({
    projectRoot,
    workspacePath,
    gitLock,
    lumpName: record.lumpName as LumpName,
    logger,
    role: 'followup',
    ...(record.pushed ? { pushedBranch: record.workBranch as BranchName } : {}),
    isClosedLocal,
    isClosedRemote: branchCheck.fresh,
    resolveContextName: (context) => context.context.name,
  });

  const followupInput: FollowupInput = {
    branch: record.pushed
      ? { name: record.workBranch as BranchName, baseBranch: record.baseBranch as BranchName, isClosed: branchCheck.isClosed }
      : undefined,
    contexts: followupContexts({ entries, record, projectRoot, workspacePath, gitLock, logger }),
    finishResult: record.finishResult,
    lumpVariables: record.lumpVariables,
    projectRoot,
    workspacePath,
    shell,
    log,
    lock: mutex.lock,
    git: liveStep ? transcribeGit(git, (message) => liveStep.onCommandOutput({ kind: 'log', contextName: 'followup', message })) : git,
    once: createFollowupOnce({ registry, id, logger }),
    state: createFollowupState({ registry, id, logger }),
    close: () => requestClose('closed'),
    onClose: (handler) => void onClose.push(handler as OnCloseHandler),
  };

  return { input: followupInput, markClosed: mutex.markClosed, drain: mutex.drain, onClose };
}
