import type { AgentCommand, AgentSession, Logger, SessionId, SessionOptions, WorkspacePath } from '@lumpcode/core';

import type { SessionRecord, SessionRegistry } from '../sessionRegistry';
import { type Handle, type HandleState, type PreparedCommand, promptOptionsOnly } from './helpers';

export type SessionLifecycleDeps = {
  lumpName: string;
  contextName: string;
  workspacePath: WorkspacePath;
  registry: SessionRegistry | undefined;
  recording: () => SessionRegistry | undefined;
  logger: Logger;
  owner: () => Promise<SessionRecord['owner']>;
  ephemeral: Map<SessionId, HandleState>;
  resolvePrepared: (explicit: AgentCommand | undefined) => Promise<PreparedCommand>;
  deleteSession: (state: HandleState) => Promise<void>;
  deleteData: (records: SessionRecord[], prepared?: PreparedCommand) => Promise<void>;
  create: (input: { prepared: PreparedCommand; options: SessionOptions; name: string | undefined }) => Promise<Handle>;
  makeSession: (state: HandleState, resumed: boolean) => Handle;
};

/** Why a recorded context session cannot be resumed here; undefined: it can. */
async function notResumableReason(input: {
  deps: Pick<SessionLifecycleDeps, 'workspacePath' | 'contextName'>;
  record: SessionRecord;
  prepared: PreparedCommand;
  explicitCommand: boolean;
  name: string;
}): Promise<string | undefined> {
  const { deps, record, prepared, explicitCommand, name } = input;
  if (record.cwd !== deps.workspacePath) return 'other workspace path';
  if (record.command !== prepared.commandName) {
    if (explicitCommand) {
      throw new Error(
        `Session "${name}" of ${deps.contextName} runs ${record.command}; it cannot be opened with ${prepared.commandName}.`,
      );
    }
    return 'other command';
  }
  const exists = await prepared.sessionExists?.({ sessionId: record.sessionId, workspacePath: deps.workspacePath }) ?? false;
  return exists ? undefined : 'session not found by the agent';
}

export async function openNamedSession(input: {
  deps: SessionLifecycleDeps;
  name: string;
  command: AgentCommand | undefined;
  options: SessionOptions;
  previous: Promise<Handle> | undefined;
}): Promise<Handle> {
  const { deps, name, command, options, previous } = input;
  const prepared = await deps.resolvePrepared(command);

  if (options.fresh === true) {
    const old = await previous?.catch(() => undefined);
    if (old !== undefined && !old.state.deleted) {
      old.state.deleted = true;
      deps.ephemeral.delete(old.state.sessionId);
      await deps.deleteSession(old.state);
    }
    const taken = await deps.recording()?.take((record) => record.lifespan === 'context'
      && record.lump === deps.lumpName && record.context === deps.contextName && record.name === name) ?? [];
    await deps.deleteData(taken, prepared);
    return deps.create({ prepared, options, name });
  }

  const recorded = deps.registry === undefined
    ? undefined
    : (await deps.registry.list({ lump: deps.lumpName, context: deps.contextName, name, lifespan: 'context' }))[0];
  if (recorded === undefined) return deps.create({ prepared, options, name });

  if (options.lifespan !== undefined && options.lifespan !== 'context') {
    throw new Error(`Session "${name}" is context; it cannot be opened as '${options.lifespan}'.`);
  }
  const reason = await notResumableReason({ deps, record: recorded, prepared, explicitCommand: command !== undefined, name });
  if (reason === undefined) {
    const maxIdleDays = options.maxIdleDays ?? recorded.maxIdleDays;
    await deps.recording()?.update(recorded.sessionId, {
      owner: await deps.owner(),
      ...(options.maxIdleDays !== undefined ? { maxIdleDays: options.maxIdleDays } : {}),
    });
    const state: HandleState = {
      prepared,
      sessionId: recorded.sessionId,
      name,
      lifespan: 'context',
      ...(maxIdleDays !== undefined ? { maxIdleDays } : {}),
      sessionOptions: promptOptionsOnly(options),
      deleted: false,
    };
    return deps.makeSession(state, true);
  }

  const taken = await deps.recording()?.take((record) => record.sessionId === recorded.sessionId) ?? [];
  await deps.deleteData(taken, prepared);
  deps.logger.info(`Session "${name}" of ${deps.contextName} replaced (${reason}).`);
  // The name stays a context session (an explicit 'ephemeral' threw above), with the recorded idle limit.
  const maxIdleDays = options.maxIdleDays ?? recorded.maxIdleDays;
  return deps.create({
    prepared,
    options: { ...options, name, lifespan: 'context', ...(maxIdleDays !== undefined ? { maxIdleDays } : {}) },
    name,
  });
}

/** The session already open under this name in this scope. */
export async function reopenSession(input: {
  deps: Pick<SessionLifecycleDeps, 'resolvePrepared' | 'recording'>;
  handle: Handle;
  command: AgentCommand | undefined;
  options: SessionOptions;
}): Promise<AgentSession> {
  const { deps, handle, command, options } = input;
  const { state } = handle;
  if (options.lifespan !== undefined && options.lifespan !== state.lifespan) {
    throw new Error(`Session "${state.name}" is ${state.lifespan}; it cannot be opened as '${options.lifespan}'.`);
  }
  if (command !== undefined) {
    const prepared = await deps.resolvePrepared(command);
    if (prepared.commandName !== state.prepared.commandName) {
      throw new Error(
        `Session "${state.name}" runs ${state.prepared.commandName}; it cannot be opened with ${prepared.commandName}.`,
      );
    }
  }
  if (options.maxIdleDays !== undefined) {
    if (state.lifespan !== 'context') {
      throw new Error(`maxIdleDays applies to 'context' sessions only; session "${state.name}" is ephemeral.`);
    }
    state.maxIdleDays = options.maxIdleDays;
    await deps.recording()?.update(state.sessionId, { maxIdleDays: options.maxIdleDays });
  }
  return handle.session;
}
