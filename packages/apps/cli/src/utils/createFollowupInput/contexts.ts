import * as path from 'node:path';

import {
  type Agent,
  type AgentSession,
  type CommandOutputEvent,
  type Context,
  createWorkflowRuntime,
  type FollowupContext,
  type FollowupContexts,
  type Logger,
  parseFollowupCommitContexts,
  type ProjectRoot,
  type WorkflowRuntime,
  type WorkspacePath,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import { contextNamesAfterLumpPrefix } from '../contextNamesAfterLumpPrefix';
import { createCliAgent } from '../createCliAgent';
import type { FollowupRecord } from '../followupRegistry';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { loadWorkflowCommandModule } from '../jsConfigToRunLumpInput/helpers';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { validateJsonSchema } from '../validateJsonSchema';
import { gitStdout } from './git';

type Track = <T>(promise: Promise<T>) => Promise<T>;

/** Counts each prompt as an in-flight call, so the close drains it. */
function trackAgent(agent: Agent, track: Track): Agent {
  const trackSession = (session: AgentSession): AgentSession => new Proxy(session, {
    get: (target, key) => (key === 'prompt'
      ? (...args: Parameters<AgentSession['prompt']>) => track(target.prompt(...args))
      : Reflect.get(target, key, target)),
  });
  const session = async (...args: unknown[]) => trackSession(await (agent.session as (...a: unknown[]) => Promise<AgentSession>)(...args));
  return { session, prompt: (...args: Parameters<Agent['prompt']>) => track(agent.prompt(...args)) } as Agent;
}

export type FollowupRuntimesInput = {
  record: FollowupRecord;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  globalConfigFolderPath: string;
  projectName: string;
  jsConfig: LumpJsConfig;
  defaultCommandModule?: AgentCommandModule;
  logger: Logger;
  signal: AbortSignal;
  scopeEnds: Array<() => unknown>;
  onCommandOutput?: (event: CommandOutputEvent) => void;
  commandModules: Map<string, AgentCommandModule>;
  track: Track;
};

/**
 * One long-lived workflow runtime per run context (no runtime-wide deadline, the host's signal),
 * plus one for `shell` / `log`. Ephemeral agent scopes end with the followup's close.
 */
export function createFollowupRuntimes(input: FollowupRuntimesInput): { contexts: FollowupContext[]; shellRuntime: WorkflowRuntime } {
  const { record, projectRoot, workspacePath, jsConfig, commandModules, logger } = input;
  const defaultCommand = jsConfig.agent?.command;
  if (typeof defaultCommand === 'string' && input.defaultCommandModule) commandModules.set(defaultCommand, input.defaultCommandModule);
  const configPaths = { localConfigFolderPath: path.join(workspacePath, '.lumpcode'), globalConfigFolderPath: input.globalConfigFolderPath };
  const cliAgent = createCliAgent({
    commandModules,
    ...(jsConfig.agent ? { agent: jsConfig.agent } : {}),
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    lumpName: record.lumpName,
    baseBranch: record.baseBranch,
    discoveryBranch: record.discoveryBranch,
    logger,
    loadCommandModule: (commandName) => loadWorkflowCommandModule({ commandName, commandModules, configPaths }),
  });
  const runtimeOf = (context: Context, withAgent: boolean) => {
    const runtime = createWorkflowRuntime({
      context,
      lumpVariables: record.lumpVariables,
      projectRoot,
      workspacePath,
      timeoutMillis: null,
      signal: input.signal,
      logger,
      lumpName: record.lumpName,
      validateJsonSchema,
      ...(input.onCommandOutput ? { onCommandOutput: input.onCommandOutput } : {}),
      ...(withAgent ? { createAgent: (agentInput) => trackAgent(cliAgent(agentInput), input.track) } : {}),
    });
    input.scopeEnds.push(() => runtime.endScope());
    return runtime;
  };
  const contexts = record.contexts.map((entry) => ({
    context: entry.context,
    result: entry.result,
    pushed: entry.pushed,
    agent: runtimeOf(entry.context, true).agent,
  }));
  return { contexts, shellRuntime: runtimeOf({ name: 'followup', variables: {} }, false) };
}

async function commitMessage(workspacePath: string, sha: string): Promise<string | undefined> {
  return gitStdout(workspacePath, ['log', '-n', '1', '--format=%B', sha, '--']).catch(() => undefined);
}

/** Read-only `contexts` with `ofCommit`: the `LUMP:` marker first, then the `LUMP-Followup:` trailer, among the run's contexts. */
export function followupContexts(input: {
  entries: FollowupContext[];
  record: FollowupRecord;
  projectRoot: string;
  workspacePath: string;
  gitLock: GitCommonDirLockContext;
  logger: Logger;
}): FollowupContexts {
  const { entries, record, workspacePath } = input;
  const byName = new Map(entries.map((entry) => [entry.context.name, entry]));
  const first = (names: string[]) => names.map((name) => byName.get(name)).find((entry) => entry !== undefined);

  async function ofCommit(sha: string): Promise<FollowupContext | undefined> {
    const trimmed = sha.trim();
    if (trimmed.length === 0 || trimmed.startsWith('-')) return undefined;
    let message = await commitMessage(workspacePath, trimmed);
    if (message === undefined && record.pushed) {
      const refreshed = await refreshRemoteTrackingRefs({ projectRoot: input.projectRoot, branches: [record.workBranch], gitLock: input.gitLock });
      if (refreshed.success) message = await commitMessage(workspacePath, trimmed);
      else input.logger.warn(`followup ${record.id}: cannot fetch ${record.workBranch}: ${refreshed.data}`);
    }
    if (message === undefined) return undefined;
    return first(contextNamesAfterLumpPrefix(message, `LUMP: ${record.lumpName} - `))
      ?? first(parseFollowupCommitContexts({ message, lumpName: record.lumpName }));
  }

  return Object.freeze(Object.assign([...entries], { ofCommit })) as FollowupContexts;
}
