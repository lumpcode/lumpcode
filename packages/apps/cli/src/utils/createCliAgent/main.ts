import { randomUUID } from 'node:crypto';

import type {
    Agent,
    AgentCommand,
    AgentCommandFn,
    AgentResult,
    AgentSession,
    CreateAgentInput,
    LumpVariables,
    PromptOptions,
    SessionId,
    SessionOptions,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import { resolveAgentCallSettings } from '../resolveAgentCallSettings';

export type LoadCliCommandModule = (commandName: string) => Promise<AgentCommandModule>;

const PROMPT_LABEL_MAX = 60;

type PreparedCommand = {
    commandFn: AgentCommandFn;
    commandName: string;
    createSession?: AgentCommandModule['createSession'];
    setupSessionId?: SessionId;
};

function commandNameOf(commandFn: AgentCommandFn): string {
    return typeof commandFn.commandName === 'string' && commandFn.commandName.length > 0
        ? commandFn.commandName
        : 'command';
}

function defaultPromptLabel(text: string): string {
    const firstLine = text.split('\n')[0] ?? '';
    return firstLine.slice(0, PROMPT_LABEL_MAX);
}

function readSessionArgs(
    commandOrOptions?: AgentCommand | (SessionOptions & { command?: AgentCommand }),
    maybeOptions?: SessionOptions & { command?: AgentCommand },
): { command?: AgentCommand; options: SessionOptions } {
    // A module passed first with options second; alone, a module reads as options with its command.
    const commandFirst = typeof commandOrOptions === 'string'
        || typeof commandOrOptions === 'function'
        || (maybeOptions !== undefined && commandOrOptions !== undefined);
    if (commandFirst) {
        if (maybeOptions?.command !== undefined) {
            throw new Error('Pass the command once: as the first argument or as options.command.');
        }
        return { command: commandOrOptions as AgentCommand, options: maybeOptions ?? {} };
    }
    const { command, ...options } = (commandOrOptions ?? {}) as SessionOptions & { command?: AgentCommand };
    return { command, options };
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

export function createCliAgent(factoryInput: {
    commandModules: Map<string, AgentCommandModule>;
    loadCommandModule: LoadCliCommandModule;
    defaultCommand?: AgentCommand;
}): (input: CreateAgentInput<LumpVariables>) => Agent {
    const { commandModules, loadCommandModule, defaultCommand } = factoryInput;

    return (input) => {
        const {
            context,
            lumpVariables,
            contextRunState,
            workspacePath,
            runAgentCall,
        } = input;

        const sessionOwners = new Map<SessionId, string>();
        const preparedByName = new Map<string, Promise<PreparedCommand>>();
        let defaultPromptSession: AgentSession | undefined;

        function claim(sessionId: SessionId, commandName: string): void {
            const owner = sessionOwners.get(sessionId);
            if (owner !== undefined && owner !== commandName) {
                throw new Error(`Session ${sessionId} belongs to command ${owner}, not ${commandName}.`);
            }
            sessionOwners.set(sessionId, commandName);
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

        async function allocateSessionId(prepared: PreparedCommand, options: SessionOptions): Promise<SessionId> {
            if (prepared.createSession === undefined) return randomUUID();
            const { model } = resolveAgentCallSettings({ lumpVariables, session: options });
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
                const commandFn = mod.command;
                commandFn.commandName = name;

                let setupSessionId: SessionId | undefined;
                if (mod.setup) {
                    const result = await mod.setup({
                        contextList: [context],
                        lumpVariables,
                        currentContextIndex: 0,
                    });
                    if (result?.contextRunState !== undefined) {
                        contextRunState[`${name}Setup`] = result.contextRunState;
                    }
                    if (typeof result?.sessionId === 'string') {
                        setupSessionId = result.sessionId;
                        claim(setupSessionId, name);
                    }
                }

                return {
                    commandFn,
                    commandName: name,
                    ...(mod.createSession !== undefined ? { createSession: mod.createSession } : {}),
                    ...(setupSessionId !== undefined ? { setupSessionId } : {}),
                };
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
            const commandFn = typeof selected === 'function' ? selected : selected?.command;
            if (typeof commandFn === 'function') {
                return { commandFn, commandName: commandNameOf(commandFn) };
            }
            throw new Error('Pass a command function or module. There is no default command for this workflow.');
        }

        function makeSession(
            prepared: PreparedCommand,
            sessionId: SessionId,
            sessionOptions: PromptOptions,
        ): AgentSession {
            return {
                command: prepared.commandName,
                sessionId,
                prompt(text, callOptions) {
                    const timeoutMillis = callOptions?.timeoutMillis ?? sessionOptions.timeoutMillis;
                    return runAgentCall({
                        commandFn: prepared.commandFn,
                        commandName: prepared.commandName,
                        prompt: text,
                        sessionId,
                        ...resolveAgentCallSettings({ lumpVariables, session: sessionOptions, call: callOptions }),
                        ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
                        label: resolvePromptLabel(text, sessionOptions, callOptions),
                    });
                },
            };
        }

        async function openSession(
            commandOrOptions?: AgentCommand | (SessionOptions & { command?: AgentCommand }),
            maybeOptions?: SessionOptions & { command?: AgentCommand },
        ): Promise<AgentSession> {
            const { command, options } = readSessionArgs(commandOrOptions, maybeOptions);
            const prepared = await resolvePrepared(command);
            const sessionId = options.sessionId ?? await allocateSessionId(prepared, options);
            claim(sessionId, prepared.commandName);
            return makeSession(prepared, sessionId, promptOptionsOnly(options));
        }

        async function prompt(text: string, options?: PromptOptions): Promise<AgentResult> {
            if (defaultPromptSession === undefined) {
                const prepared = await resolvePrepared(undefined);
                const sessionId = prepared.setupSessionId ?? await allocateSessionId(prepared, {});
                if (prepared.setupSessionId === undefined) {
                    claim(sessionId, prepared.commandName);
                }
                defaultPromptSession = makeSession(prepared, sessionId, {});
            }
            return defaultPromptSession.prompt(text, options);
        }

        return {
            session: openSession,
            prompt,
        };
    };
}
