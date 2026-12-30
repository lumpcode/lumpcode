import { randomUUID } from 'node:crypto';

import {
  type Agent,
  type AgentCommand,
  type AgentResult,
  type AgentSession,
  type CreateAgentInput,
  isSessionId,
  type Logger,
  type LumpVariables,
  type PromptOptions,
  type SessionId,
  type SessionOptions,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpAgentConfig } from '../../types/LumpAgentConfig';
import { deleteSessionData } from '../deleteSessionData';
import { readOwnStartId } from '../processStartId';
import { rejectCommandLifecycleExports } from '../rejectCommandLifecycleExports';
import { type AgentCallSettingsLayer, resolveAgentCallSettings } from '../resolveAgentCallSettings';
import { openSessionRegistry, type SessionRecord, type SessionRegistry } from '../sessionRegistry';
import {
  commandNameOf,
  DEFAULT_MAX_IDLE_DAYS,
  type Handle,
  type HandleState,
  type LoadCliCommandModule,
  moduleOf,
  type PreparedCommand,
  preparedFrom,
  promptOptionsOnly,
  readSessionArgs,
  resolvePromptLabel,
  type SessionArgs,
  validateSessionOptions,
} from './helpers';
import { openNamedSession, reopenSession, type SessionLifecycleDeps } from './sessionLifecycle';

export type { LoadCliCommandModule };

/** One instance per workflow: each call of the returned factory is one scope. */
export function createCliAgent(factoryInput: {
  commandModules: Map<string, AgentCommandModule>;
  loadCommandModule: LoadCliCommandModule;
  /** The lump's agent: `command` is the default command, the rest the lump layer of call settings. */
  agent?: LumpAgentConfig;
  globalConfigFolderPath: string;
  /** The registry's project. Undefined: sessions run unrecorded. */
  projectName: string | undefined;
  lumpName: string;
  /** The resolved base branch. */
  baseBranch: string;
  /** The branch the run loaded the lump from. */
  discoveryBranch: string;
  logger: Logger;
}): (input: CreateAgentInput<LumpVariables>) => Agent {
  const { commandModules, loadCommandModule, globalConfigFolderPath, projectName, lumpName, baseBranch, discoveryBranch, logger } = factoryInput;
  const { command: defaultCommand, ...lumpLayer } = factoryInput.agent ?? {};
  const lump = lumpLayer as AgentCallSettingsLayer;
  const registry: SessionRegistry | undefined = projectName !== undefined
    ? openSessionRegistry({ globalConfigFolderPath, projectName, logger })
    : undefined;

  function recording(): SessionRegistry | undefined {
    return registry?.writable ? registry : undefined;
  }

  return (input) => {
    const { context, lumpVariables, workspacePath, runAgentCall, onScopeEnd } = input;

    const preparedByName = new Map<string, Promise<PreparedCommand>>();
    /** This scope's named sessions: one promise per name, so concurrent first calls share it. */
    const named = new Map<string, { promise: Promise<Handle>; state?: HandleState }>();
    /** This scope's ephemeral sessions, deleted when the scope ends. */
    const ephemeral = new Map<SessionId, HandleState>();

    async function owner(): Promise<SessionRecord['owner']> {
      return { pid: process.pid, startId: await readOwnStartId() };
    }

    async function recordOf(state: HandleState): Promise<SessionRecord> {
      return {
        sessionId: state.sessionId,
        lump: lumpName,
        context: context.name,
        ...(state.name !== undefined ? { name: state.name } : {}),
        command: state.prepared.commandName,
        loadable: state.prepared.loadable,
        cwd: workspacePath,
        baseBranch,
        discoveryBranch,
        lifespan: state.lifespan,
        ...(state.maxIdleDays !== undefined ? { maxIdleDays: state.maxIdleDays } : {}),
        owner: await owner(),
        lastUsedAt: new Date().toISOString(),
      };
    }

    /** A record of another scope or command: loaded by tag when it can be. */
    async function loadRecordModule(record: SessionRecord): Promise<AgentCommandModule | undefined> {
      if (!record.loadable) return undefined;
      try {
        return await loadCommandModule(record.command);
      } catch {
        return undefined;
      }
    }

    async function deleteData(records: SessionRecord[], prepared?: PreparedCommand): Promise<void> {
      if (records.length === 0) return;
      await deleteSessionData({
        records,
        loadCommandModule: async (record) => prepared !== undefined && record.command === prepared.commandName
          ? moduleOf(prepared)
          : loadRecordModule(record),
        logger,
      });
    }

    /** Removes a session's record (when recorded) and deletes its agent data. */
    async function deleteSession(state: HandleState): Promise<void> {
      const record = await recordOf(state);
      await recording()?.take((existing) => existing.sessionId === state.sessionId);
      await deleteData([record], state.prepared);
    }

    async function put(state: HandleState): Promise<void> {
      const replaced = await recording()?.put(await recordOf(state));
      if (replaced !== undefined) await deleteData([replaced], state.prepared);
    }

    async function allocateSessionId(prepared: PreparedCommand, options: PromptOptions): Promise<SessionId> {
      let rawId: string;
      if (prepared.createSession === undefined) {
        rawId = randomUUID();
      } else {
        const { model } = resolveAgentCallSettings({ lump, session: options });
        rawId = await prepared.createSession({
          lumpVariables,
          ...(model !== undefined ? { model } : {}),
          workspacePath,
        });
      }
      if (!isSessionId(rawId)) {
        throw new Error(`Command "${prepared.commandName}" returned an invalid session id.`);
      }
      return rawId;
    }

    async function prepareNamed(name: string): Promise<PreparedCommand> {
      const pending = preparedByName.get(name);
      if (pending !== undefined) return pending;

      const loading = (async (): Promise<PreparedCommand> => {
        let mod = commandModules.get(name);
        if (mod === undefined) {
          mod = await loadCommandModule(name);
        }
        mod.command.commandName = name;
        return preparedFrom(mod, name, true);
      })();

      preparedByName.set(name, loading);
      try {
        return await loading;
      } catch (error) {
        preparedByName.delete(name);
        throw error;
      }
    }

    async function resolvePrepared(explicit: AgentCommand | undefined): Promise<PreparedCommand> {
      const selected = explicit !== undefined ? explicit : defaultCommand;
      if (typeof selected === 'string') return prepareNamed(selected);
      if (typeof selected === 'function') {
        return { commandFn: selected, commandName: commandNameOf(selected), loadable: false };
      }
      if (typeof selected?.command === 'function') {
        const name = commandNameOf(selected.command);
        const rejected = rejectCommandLifecycleExports({ module: selected, name });
        if (!rejected.success) throw new Error(rejected.data);
        return preparedFrom(selected as AgentCommandModule, name, false);
      }
      throw new Error('Pass a command function or module. There is no default command for this workflow.');
    }

    /** Before a context handle's prompt: the newest session wins its name. */
    async function checkContextRecord(state: HandleState): Promise<void> {
      const recorded = recording();
      if (state.lifespan !== 'context' || recorded === undefined) return;
      const now = new Date().toISOString();
      if (await recorded.update(state.sessionId, { lastUsedAt: now })) return;
      if (!recorded.writable) return;
      const holders = await recorded.list({ lump: lumpName, context: context.name, name: state.name, lifespan: 'context' });
      if (holders.length > 0) {
        throw new Error(`Session "${state.name}" of ${context.name} was replaced by a newer one.`);
      }
      state.sessionId = await allocateSessionId(state.prepared, state.sessionOptions);
      await put(state);
      logger.warn(`Session "${state.name}" of ${context.name} was deleted; continuing in a new session.`);
    }

    function makeSession(state: HandleState, resumed: boolean): Handle {
      const session: AgentSession = {
        command: state.prepared.commandName,
        get sessionId() {
          return state.sessionId;
        },
        name: state.name,
        lifespan: state.lifespan,
        resumed,
        async prompt(text, callOptions) {
          if (state.deleted) throw new Error(`Session "${state.name ?? state.sessionId}" was deleted.`);
          await checkContextRecord(state);
          const { sessionOptions } = state;
          const timeoutMillis = callOptions?.timeoutMillis ?? sessionOptions.timeoutMillis;
          return runAgentCall({
            commandFn: state.prepared.commandFn,
            commandName: state.prepared.commandName,
            prompt: text,
            sessionId: state.sessionId,
            ...resolveAgentCallSettings({ lump, session: sessionOptions, call: callOptions }),
            ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
            label: resolvePromptLabel(text, sessionOptions, callOptions),
            ...(state.prepared.extractAnswer !== undefined ? { extractAnswer: state.prepared.extractAnswer } : {}),
          });
        },
        async delete() {
          if (state.deleted) return;
          state.deleted = true;
          if (state.name !== undefined && named.get(state.name)?.state === state) named.delete(state.name);
          ephemeral.delete(state.sessionId);
          await deleteSession(state);
        },
      };
      return { session, state };
    }

    /** Allocates a session id (via `createSession`, or a UUID when absent) and records the session. */
    async function create(createInput: {
      prepared: PreparedCommand;
      options: SessionOptions;
      name: string | undefined;
    }): Promise<Handle> {
      const { prepared, options, name } = createInput;
      const lifespan = options.lifespan ?? 'ephemeral';
      if (lifespan === 'ephemeral' && options.maxIdleDays !== undefined) {
        throw new Error(`maxIdleDays applies to 'context' sessions only; session "${name}" is ephemeral.`);
      }
      const sessionOptions = promptOptionsOnly(options);
      const state: HandleState = {
        prepared,
        sessionId: await allocateSessionId(prepared, sessionOptions),
        name,
        lifespan,
        ...(lifespan === 'context' ? { maxIdleDays: options.maxIdleDays ?? DEFAULT_MAX_IDLE_DAYS } : {}),
        sessionOptions,
        deleted: false,
      };
      if (lifespan === 'ephemeral') ephemeral.set(state.sessionId, state);
      await put(state);
      return makeSession(state, false);
    }

    const lifecycleDeps: SessionLifecycleDeps = {
      lumpName,
      contextName: context.name,
      workspacePath,
      registry,
      recording,
      logger,
      owner,
      ephemeral,
      resolvePrepared,
      deleteSession,
      deleteData,
      create,
      makeSession,
    };

    async function openSession(
      commandOrOptions?: AgentCommand | SessionArgs,
      maybeOptions?: SessionArgs,
    ): Promise<AgentSession> {
      const { command, options } = readSessionArgs(commandOrOptions, maybeOptions);
      validateSessionOptions(options);
      const { name } = options;

      if (name === undefined) {
        const prepared = await resolvePrepared(command);
        return (await create({ prepared, options, name: undefined })).session;
      }

      const open = named.get(name);
      if (open !== undefined && options.fresh !== true) {
        return reopenSession({ deps: lifecycleDeps, handle: await open.promise, command, options });
      }
      // Set before any await, so concurrent first calls share one promise.
      const entry: { promise: Promise<Handle>; state?: HandleState } = {
        promise: openNamedSession({ deps: lifecycleDeps, name, command, options, previous: open?.promise }),
      };
      named.set(name, entry);
      try {
        const handle = await entry.promise;
        entry.state = handle.state;
        return handle.session;
      } catch (error) {
        if (named.get(name) === entry) named.delete(name);
        throw error;
      }
    }

    async function prompt(text: string, options?: PromptOptions): Promise<AgentResult> {
      const session = await openSession({ name: 'default' });
      return session.prompt(text, options);
    }

    onScopeEnd(async () => {
      const states = [...ephemeral.values()];
      ephemeral.clear();
      if (states.length === 0) return;
      const ids = new Set(states.map((state) => state.sessionId));
      await recording()?.take((record) => record.lifespan === 'ephemeral' && ids.has(record.sessionId));
      for (const state of states) {
        state.deleted = true;
        await deleteData([await recordOf(state)], state.prepared);
      }
    });

    return {
      session: openSession,
      prompt,
    } as Agent;
  };
}
