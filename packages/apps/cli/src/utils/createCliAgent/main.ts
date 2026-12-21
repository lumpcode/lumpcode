import { randomUUID } from 'node:crypto';

import type {
    Agent,
    AgentCommand,
    AgentCommandFn,
    AgentResult,
    AgentSession,
    CreateAgentInput,
    Logger,
    LumpVariables,
    PromptOptions,
    SessionId,
    SessionLifespan,
    SessionOptions,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpAgentConfig } from '../../types/LumpAgentConfig';
import { deleteSessionData } from '../deleteSessionData';
import { readOwnStartId } from '../processStartId';
import { rejectCommandLifecycleExports } from '../rejectCommandLifecycleExports';
import { resolveAgentCallSettings, type AgentCallSettingsLayer } from '../resolveAgentCallSettings';
import { openSessionRegistry, type SessionRecord, type SessionRegistry } from '../sessionRegistry';

export type LoadCliCommandModule = (commandName: string) => Promise<AgentCommandModule>;

const PROMPT_LABEL_MAX = 60;
const DEFAULT_MAX_IDLE_DAYS = 30;
const LIFESPANS: readonly SessionLifespan[] = ['ephemeral', 'context'];

type PreparedCommand = {
    commandFn: AgentCommandFn;
    commandName: string;
    /** A tag (preset or `.lumpcode/commands` module): a later process can load it. */
    loadable: boolean;
    createSession?: AgentCommandModule['createSession'];
    sessionExists?: AgentCommandModule['sessionExists'];
    deleteSession?: AgentCommandModule['deleteSession'];
};

/** What a session handle knows; `sessionId` changes when a deleted context session continues in a new one. */
type HandleState = {
    prepared: PreparedCommand;
    sessionId: SessionId;
    name: string | undefined;
    lifespan: SessionLifespan;
    maxIdleDays?: number;
    sessionOptions: PromptOptions;
    deleted: boolean;
};

type Handle = { session: AgentSession; state: HandleState };

type SessionArgs = SessionOptions & { command?: AgentCommand };

function commandNameOf(commandFn: AgentCommandFn): string {
    return typeof commandFn.commandName === 'string' && commandFn.commandName.length > 0
        ? commandFn.commandName
        : 'command';
}

function preparedFrom(mod: AgentCommandModule, commandName: string, loadable: boolean): PreparedCommand {
    return {
        commandFn: mod.command,
        commandName,
        loadable,
        ...(mod.createSession !== undefined ? { createSession: mod.createSession } : {}),
        ...(mod.sessionExists !== undefined ? { sessionExists: mod.sessionExists } : {}),
        ...(mod.deleteSession !== undefined ? { deleteSession: mod.deleteSession } : {}),
    };
}

function moduleOf(prepared: PreparedCommand): AgentCommandModule {
    return {
        command: prepared.commandFn,
        ...(prepared.deleteSession !== undefined ? { deleteSession: prepared.deleteSession } : {}),
    };
}

function defaultPromptLabel(text: string): string {
    const firstLine = text.split('\n')[0] ?? '';
    return firstLine.slice(0, PROMPT_LABEL_MAX);
}

function readSessionArgs(
    commandOrOptions?: AgentCommand | SessionArgs,
    maybeOptions?: SessionArgs,
): { command?: AgentCommand; options: SessionOptions } {
    // A module passed first with options second; alone, an object whose command is a function is the module.
    const commandFirst = typeof commandOrOptions === 'string'
        || typeof commandOrOptions === 'function'
        || (maybeOptions !== undefined && commandOrOptions !== undefined);
    if (commandFirst) {
        if (maybeOptions?.command !== undefined) {
            throw new Error('Pass the command once: as the first argument or as options.command.');
        }
        return { command: commandOrOptions as AgentCommand, options: maybeOptions ?? {} };
    }
    const { command, ...options } = (commandOrOptions ?? {}) as SessionArgs;
    // A lone object with a command function is the module itself (its createSession, its exports).
    if (typeof command === 'function') return { command: commandOrOptions as AgentCommand, options };
    return { command, options };
}

/** The mixes the types forbid, from untyped code: one message per rule. */
function validateSessionOptions(options: SessionOptions): void {
    const { name, lifespan, maxIdleDays, fresh } = options as {
        name?: unknown; lifespan?: unknown; maxIdleDays?: unknown; fresh?: unknown;
    };
    if (name === undefined) {
        if (lifespan !== undefined || maxIdleDays !== undefined || fresh !== undefined) {
            throw new Error('lifespan, maxIdleDays and fresh need a name: agent.session({ name, ... }).');
        }
        return;
    }
    if (typeof name !== 'string' || name.length === 0) {
        throw new Error('A session name must be a non-empty string.');
    }
    if (lifespan !== undefined && !LIFESPANS.includes(lifespan as SessionLifespan)) {
        throw new Error(`A session lifespan is 'ephemeral' or 'context' (got ${JSON.stringify(lifespan)}).`);
    }
    if (maxIdleDays !== undefined) {
        if (typeof maxIdleDays !== 'number' || !Number.isFinite(maxIdleDays) || maxIdleDays <= 0) {
            throw new Error(`maxIdleDays must be a positive number (got ${JSON.stringify(maxIdleDays)}).`);
        }
        if (lifespan === 'ephemeral') {
            throw new Error("maxIdleDays applies to 'context' sessions only, not 'ephemeral' ones.");
        }
    }
}

function promptOptionsOnly(options: SessionOptions): PromptOptions {
    return {
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.options !== undefined ? { options: options.options } : {}),
        ...(options.extraArgs !== undefined ? { extraArgs: options.extraArgs } : {}),
        ...(options.timeoutMillis !== undefined ? { timeoutMillis: options.timeoutMillis } : {}),
        ...(options.label !== undefined ? { label: options.label } : {}),
    };
}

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

        function resolvePromptLabel(
            text: string,
            sessionOptions: PromptOptions,
            callOptions?: PromptOptions,
        ): string {
            if (callOptions?.label !== undefined) return callOptions.label;
            if (sessionOptions.label !== undefined) return sessionOptions.label;
            return defaultPromptLabel(text);
        }

        async function allocateSessionId(prepared: PreparedCommand, options: PromptOptions): Promise<SessionId> {
            if (prepared.createSession === undefined) return randomUUID();
            const { model } = resolveAgentCallSettings({ lump, session: options });
            return prepared.createSession({
                lumpVariables,
                ...(model !== undefined ? { model } : {}),
                workspacePath,
            });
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

        /** Creates a session through the command's createSession and records it. */
        async function create(input: {
            prepared: PreparedCommand;
            options: SessionOptions;
            name: string | undefined;
        }): Promise<Handle> {
            const { prepared, options, name } = input;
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

        /** Why a recorded context session cannot be resumed here; undefined: it can. */
        async function notResumableReason(input: {
            record: SessionRecord;
            prepared: PreparedCommand;
            explicitCommand: boolean;
            name: string;
        }): Promise<string | undefined> {
            const { record, prepared, explicitCommand, name } = input;
            if (record.cwd !== workspacePath) return 'other workspace path';
            if (record.command !== prepared.commandName) {
                if (explicitCommand) {
                    throw new Error(
                        `Session "${name}" of ${context.name} runs ${record.command}; it cannot be opened with ${prepared.commandName}.`,
                    );
                }
                return 'other command';
            }
            const exists = await prepared.sessionExists?.({ sessionId: record.sessionId, workspacePath }) ?? false;
            return exists ? undefined : 'session not found by the agent';
        }

        async function openNamed(input: {
            name: string;
            command: AgentCommand | undefined;
            options: SessionOptions;
            previous: Promise<Handle> | undefined;
        }): Promise<Handle> {
            const { name, command, options, previous } = input;
            const prepared = await resolvePrepared(command);

            if (options.fresh === true) {
                const old = await previous?.catch(() => undefined);
                if (old !== undefined && !old.state.deleted) {
                    old.state.deleted = true;
                    ephemeral.delete(old.state.sessionId);
                    await deleteSession(old.state);
                }
                const taken = await recording()?.take((record) => record.lifespan === 'context'
                    && record.lump === lumpName && record.context === context.name && record.name === name) ?? [];
                await deleteData(taken, prepared);
                return create({ prepared, options, name });
            }

            const recorded = registry === undefined
                ? undefined
                : (await registry.list({ lump: lumpName, context: context.name, name, lifespan: 'context' }))[0];
            if (recorded === undefined) return create({ prepared, options, name });

            if (options.lifespan !== undefined && options.lifespan !== 'context') {
                throw new Error(`Session "${name}" is context; it cannot be opened as '${options.lifespan}'.`);
            }
            const reason = await notResumableReason({ record: recorded, prepared, explicitCommand: command !== undefined, name });
            if (reason === undefined) {
                const maxIdleDays = options.maxIdleDays ?? recorded.maxIdleDays;
                await recording()?.update(recorded.sessionId, {
                    owner: await owner(),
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
                return makeSession(state, true);
            }

            const taken = await recording()?.take((record) => record.sessionId === recorded.sessionId) ?? [];
            await deleteData(taken, prepared);
            logger.info(`Session "${name}" of ${context.name} replaced (${reason}).`);
            // The name stays a context session (an explicit 'ephemeral' threw above), with the recorded idle limit.
            const maxIdleDays = options.maxIdleDays ?? recorded.maxIdleDays;
            return create({
                prepared,
                options: { ...options, name, lifespan: 'context', ...(maxIdleDays !== undefined ? { maxIdleDays } : {}) },
                name,
            });
        }

        /** The session already open under this name in this scope. */
        async function reopen(handle: Handle, command: AgentCommand | undefined, options: SessionOptions): Promise<AgentSession> {
            const { state } = handle;
            if (options.lifespan !== undefined && options.lifespan !== state.lifespan) {
                throw new Error(`Session "${state.name}" is ${state.lifespan}; it cannot be opened as '${options.lifespan}'.`);
            }
            if (command !== undefined) {
                const prepared = await resolvePrepared(command);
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
                await recording()?.update(state.sessionId, { maxIdleDays: options.maxIdleDays });
            }
            return handle.session;
        }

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
                return reopen(await open.promise, command, options);
            }
            // Set before any await, so concurrent first calls share one promise.
            const entry: { promise: Promise<Handle>; state?: HandleState } = {
                promise: openNamed({ name, command, options, previous: open?.promise }),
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
