import { randomUUID } from 'node:crypto';

import type {
    Agent,
    AgentCommand,
    AgentCommandFn,
    AgentResult,
    AgentSession,
    CommandDescriptor,
    CommandOutputEvent,
    Context,
    CreateAgentInput,
    HistoryEntry,
    JsonObject,
    Logger,
    LumpVariables,
    Once,
    PromptOptions,
    SessionId,
    SessionLifespan,
    SessionOptions,
    Shell,
    ShellOptions,
    ShellResult,
} from '../../types';
import { createOnce } from '../createOnce';
import { execBinary } from '../execBinary';
import { detectSystemdScope, systemdScopeUnitName } from '../../utils';

/** setTimeout delays above this are clamped to 1ms. */
const MAX_TIMEOUT_MILLIS = 2_147_483_647;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const PROMPT_LABEL_MAX = 60;
/**
 * A call that stays alone streams. Hold its first chunks briefly so a second
 * call started while this one is still producing keeps the two outputs
 * unmixed; parallel calls then flush per call, in the order they finish.
 */
const SOLE_CALL_STREAM_DELAY_MS = 400;

export type CreateWorkflowRuntimeInput<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
> = {
    context: Context;
    lumpVariables: V;
    projectRoot: string;
    workspacePath: string;
    /** Default command for `agent.session()`: a function or a `{ command }` module. A string tag fails at call time. */
    command?: AgentCommand;
    /** Whole-workflow timeout. Omitted: 2 hours. */
    timeoutMillis?: number;
    /** Run abort signal (Ctrl-C, daemon stop, watchdog). */
    signal?: AbortSignal;
    onCommandOutput?: (event: CommandOutputEvent) => void;
    logger?: Logger;
    createAgent?: (input: CreateAgentInput<V>) => Agent;
    /**
     * Replaces `AbortSignal.timeout` for the workflow deadline.
     * Called once with the resolved timeout (step, else this input, else 2 hours).
     */
    createTimeoutSignal?: (timeoutMillis: number) => AbortSignal;
    /** Names the per-call systemd scope when one is available. */
    lumpName?: string;
    onHistoryEntry?: (entry: HistoryEntry<V, RV>) => Promise<void> | void;
    /** The batch's once store. Omitted: a store for this runtime only. */
    once?: Once;
};

export type WorkflowRuntime = {
    agent: Agent;
    shell: Shell;
    /** Bound to the run signal and the workflow timeout. */
    signal: AbortSignal;
    log: (message: string) => void;
    once: Once;
    /** Runs the `onScopeEnd` callbacks once, in registration order; a throw is logged, never rethrown. */
    endScope: () => Promise<void>;
};

type LiveCall = {
    overlapped: boolean;
    streaming: boolean;
    settled: boolean;
    bufferedChunks: CommandOutputEvent[];
    promoteTimer?: ReturnType<typeof setTimeout>;
};

type CallSettings = {
    model?: string;
    extraArgs?: string[];
    options: JsonObject;
};

/** model / extraArgs / options to record, each only when set. */
function recordedSettings(settings: { model?: string; extraArgs?: string[]; options?: JsonObject }): {
    model?: string;
    extraArgs?: string[];
    options?: JsonObject;
} {
    return {
        ...(settings.model !== undefined ? { model: settings.model } : {}),
        ...(settings.extraArgs !== undefined ? { extraArgs: settings.extraArgs } : {}),
        ...(settings.options !== undefined && Object.keys(settings.options).length > 0
            ? { options: settings.options }
            : {}),
    };
}

type ProcessOutcome = {
    output: string;
    succeeded: boolean;
    exitCode: number | null;
    timedOut: boolean;
    aborted: boolean;
};

function abortError(): Error {
    const error = new Error('Process aborted');
    error.name = 'AbortError';
    return error;
}

function defaultPromptLabel(text: string): string {
    const firstLine = text.split('\n')[0] ?? '';
    return firstLine.slice(0, PROMPT_LABEL_MAX);
}

function combinedOutput(stdout?: string, stderr?: string): string {
    return `${stdout ?? ''}${stderr ?? ''}`;
}

function mergeEnv(
    descriptorEnv?: Record<string, string>,
    optionEnv?: Record<string, string>,
): NodeJS.ProcessEnv | undefined {
    if (descriptorEnv === undefined && optionEnv === undefined) return undefined;
    return { ...process.env, ...descriptorEnv, ...optionEnv };
}

function shellCommandText(command: string | CommandDescriptor): string {
    if (typeof command === 'string') return command;
    return [command.executable, ...command.args].join(' ');
}

export function createWorkflowRuntime<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
>(input: CreateWorkflowRuntimeInput<V, RV>): WorkflowRuntime {
    const {
        context,
        lumpVariables,
        projectRoot,
        workspacePath,
        command: defaultCommand,
        timeoutMillis,
        signal: runSignal,
        onCommandOutput,
        logger,
        createAgent,
        createTimeoutSignal,
        lumpName,
        onHistoryEntry,
        once = createOnce({ logger }),
    } = input;

    const deadline = timeoutMillis ?? TWO_HOURS_MS;
    const timeoutSignal = (createTimeoutSignal ?? ((millis: number) => AbortSignal.timeout(millis)))(deadline);
    const signal = runSignal !== undefined
        ? AbortSignal.any([runSignal, timeoutSignal])
        : timeoutSignal;

    const liveCalls = new Set<LiveCall>();
    const promptsInFlight = new Set<string>();
    const namedSessions = new Map<string, AgentSession>();
    const scopeEndCallbacks: Array<() => Promise<void>> = [];
    let scopeEnded = false;

    function emit(event: CommandOutputEvent): void {
        onCommandOutput?.(event);
    }

    function beginCall(): LiveCall {
        const call: LiveCall = {
            overlapped: false,
            streaming: false,
            settled: false,
            bufferedChunks: [],
        };
        liveCalls.add(call);
        if (liveCalls.size > 1) {
            for (const other of liveCalls) {
                other.overlapped = true;
                other.streaming = false;
                if (other.promoteTimer !== undefined) {
                    clearTimeout(other.promoteTimer);
                    other.promoteTimer = undefined;
                }
            }
        }
        return call;
    }

    function promoteToStreaming(call: LiveCall): void {
        call.promoteTimer = undefined;
        if (call.settled || call.overlapped || !liveCalls.has(call) || liveCalls.size !== 1) return;
        call.streaming = true;
        const chunks = call.bufferedChunks.splice(0);
        for (const chunk of chunks) emit(chunk);
    }

    function pushChunk(call: LiveCall, event: CommandOutputEvent): void {
        if (call.streaming && !call.overlapped && liveCalls.size === 1) {
            emit(event);
            return;
        }
        call.bufferedChunks.push(event);
        if (
            !call.overlapped
            && !call.streaming
            && liveCalls.size === 1
            && call.promoteTimer === undefined
        ) {
            call.promoteTimer = setTimeout(() => promoteToStreaming(call), SOLE_CALL_STREAM_DELAY_MS);
        }
    }

    function finishCall(call: LiveCall): void {
        if (call.settled) return;
        call.settled = true;
        if (call.promoteTimer !== undefined) {
            clearTimeout(call.promoteTimer);
            call.promoteTimer = undefined;
        }
        liveCalls.delete(call);
        const chunks = call.bufferedChunks.splice(0);
        for (const chunk of chunks) emit(chunk);
    }

    /** Call over session; options per top-level key. Core reads no lumpVariables key here. */
    function layerCallSettings(sessionOptions: PromptOptions, callOptions?: PromptOptions): CallSettings {
        const model = callOptions?.model ?? sessionOptions.model;
        const extraArgs = callOptions?.extraArgs ?? sessionOptions.extraArgs;
        const options: JsonObject = {};
        for (const layer of [sessionOptions.options, callOptions?.options]) {
            for (const [key, value] of Object.entries(layer ?? {})) {
                if (value !== undefined) options[key] = value;
            }
        }
        return {
            ...(model !== undefined ? { model } : {}),
            ...(extraArgs !== undefined ? { extraArgs } : {}),
            options,
        };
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

    async function runBinary(binary: {
        executable: string;
        args: string[];
        cwd: string;
        env?: NodeJS.ProcessEnv;
        timeoutMillis?: number;
        call: LiveCall;
    }): Promise<ProcessOutcome> {
        const scopeSupport = await detectSystemdScope();
        const execResult = await execBinary({
            binaryPath: binary.executable,
            args: binary.args,
            cwd: binary.cwd,
            timeoutMillis: binary.timeoutMillis ?? MAX_TIMEOUT_MILLIS,
            stdio: ['inherit', 'pipe', 'pipe'],
            signal,
            logger,
            isolation: scopeSupport.available
                ? {
                    kind: 'systemdScope',
                    unitName: systemdScopeUnitName({ lumpName, contextName: context.name }),
                }
                : { kind: 'processGroup' },
            ...(binary.env !== undefined ? { env: binary.env } : {}),
            onChunk: ({ stream, chunk }) => {
                pushChunk(binary.call, {
                    kind: 'chunk',
                    contextName: context.name,
                    stream,
                    chunk,
                });
            },
        });

        if (signal.aborted || (!execResult.success && execResult.data.reason === 'aborted')) {
            const output = execResult.success
                ? combinedOutput(execResult.data.stdout, execResult.data.stderr)
                : combinedOutput(execResult.data.stdout, execResult.data.stderr);
            return { output, succeeded: false, exitCode: null, timedOut: false, aborted: true };
        }

        if (!execResult.success && execResult.data.reason === 'timeout') {
            return {
                output: combinedOutput(execResult.data.stdout, execResult.data.stderr),
                succeeded: false,
                exitCode: null,
                timedOut: true,
                aborted: false,
            };
        }

        if (!execResult.success) {
            return {
                output: combinedOutput(execResult.data.stdout, execResult.data.stderr),
                succeeded: false,
                exitCode: execResult.data.code ?? null,
                timedOut: false,
                aborted: false,
            };
        }

        return {
            output: combinedOutput(execResult.data.stdout, execResult.data.stderr),
            succeeded: true,
            exitCode: 0,
            timedOut: false,
            aborted: false,
        };
    }

    async function recordCall(entry: {
        kind: 'prompt' | 'shell';
        label: string;
        command: string;
        prompt: string;
        outcome: ProcessOutcome;
        sessionId?: SessionId;
        settings?: { model?: string; extraArgs?: string[]; options?: JsonObject };
    }): Promise<void> {
        if (!onHistoryEntry) return;
        await onHistoryEntry({
            commandResult: entry.outcome.output,
            commandSucceeded: entry.outcome.succeeded,
            context,
            prompt: entry.prompt,
            lumpVariables,
            projectRoot,
            kind: entry.kind,
            label: entry.label,
            command: entry.command,
            ...(entry.sessionId !== undefined ? { sessionId: entry.sessionId } : {}),
            ...(entry.settings !== undefined ? recordedSettings(entry.settings) : {}),
        });
    }

    function emitEnd(outcome: ProcessOutcome | undefined): void {
        emit({
            kind: 'end',
            contextName: context.name,
            succeeded: outcome?.succeeded ?? false,
            exitCode: outcome?.exitCode ?? null,
            timedOut: outcome?.timedOut ?? false,
        });
    }

    async function runShell(
        command: string | CommandDescriptor,
        options?: ShellOptions,
    ): Promise<ShellResult> {
        if (signal.aborted) throw abortError();

        const commandText = shellCommandText(command);
        const executable = typeof command === 'string' ? 'sh' : command.executable;
        const args = typeof command === 'string' ? ['-c', command] : command.args;
        const descriptorEnv = typeof command === 'string' ? undefined : command.env;
        const label = options?.label ?? commandText;
        const call = beginCall();

        emit({
            kind: 'start',
            contextName: context.name,
            executable,
            callKind: 'shell',
            label,
            lumpVariables,
        });

        let outcome: ProcessOutcome | undefined;
        try {
            outcome = await runBinary({
                executable,
                args,
                cwd: options?.cwd ?? workspacePath,
                env: mergeEnv(descriptorEnv, options?.env),
                timeoutMillis: options?.timeoutMillis,
                call,
            });
        } finally {
            finishCall(call);
            emitEnd(outcome);
        }

        if (outcome) {
            await recordCall({
                kind: 'shell',
                label,
                command: commandText,
                prompt: '',
                outcome,
            });
            if (outcome.aborted) throw abortError();
            return {
                output: outcome.output,
                succeeded: outcome.succeeded,
                exitCode: outcome.exitCode,
                timedOut: outcome.timedOut,
            };
        }
        throw abortError();
    }

    const shell: Shell = (command, options) => runShell(command, options);

    async function runAgentCall(
        callInput: Parameters<CreateAgentInput<V>['runAgentCall']>[0],
    ): Promise<AgentResult> {
        if (signal.aborted) throw abortError();
        if (promptsInFlight.has(callInput.sessionId)) {
            throw new Error(`Session ${callInput.sessionId} is already running a prompt.`);
        }
        promptsInFlight.add(callInput.sessionId);

        const call = beginCall();
        const label = callInput.label ?? defaultPromptLabel(callInput.prompt);
        let outcome: ProcessOutcome | undefined;
        let started = false;

        try {
            const descriptor = await callInput.commandFn({
                prompt: callInput.prompt,
                sessionId: callInput.sessionId,
                ...(callInput.model !== undefined ? { model: callInput.model } : {}),
                ...(callInput.extraArgs !== undefined ? { extraArgs: callInput.extraArgs } : {}),
                options: callInput.options ?? {},
                context,
                lumpVariables,
                projectRoot,
                workspacePath,
            });

            if (descriptor != null) {
                started = true;
                emit({
                    kind: 'start',
                    contextName: context.name,
                    executable: descriptor.executable,
                    callKind: 'prompt',
                    label,
                    sessionId: callInput.sessionId,
                    commandName: callInput.commandName,
                    lumpVariables,
                    ...recordedSettings(callInput),
                });
                outcome = await runBinary({
                    executable: descriptor.executable,
                    args: descriptor.args,
                    cwd: workspacePath,
                    env: mergeEnv(descriptor.env, undefined),
                    timeoutMillis: callInput.timeoutMillis,
                    call,
                });
            } else {
                outcome = {
                    output: '',
                    succeeded: true,
                    exitCode: 0,
                    timedOut: false,
                    aborted: false,
                };
            }
        } finally {
            finishCall(call);
            promptsInFlight.delete(callInput.sessionId);
            if (started) emitEnd(outcome);
        }

        if (!outcome) throw abortError();
        await recordCall({
            kind: 'prompt',
            label,
            command: callInput.commandName,
            prompt: callInput.prompt,
            outcome,
            sessionId: callInput.sessionId,
            settings: callInput,
        });
        if (outcome.aborted) throw abortError();
        return {
            output: outcome.output,
            succeeded: outcome.succeeded,
            exitCode: outcome.exitCode,
            timedOut: outcome.timedOut,
        };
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

    function resolveCommandFn(explicit: AgentCommand | undefined): AgentCommandFn {
        const selected = explicit !== undefined ? explicit : defaultCommand;
        if (typeof selected === 'string') {
            throw new Error(
                `Command tags like "${selected}" need a host that resolves them (the Lumpcode CLI); pass a command function or module.`,
            );
        }
        if (typeof selected === 'function') return selected;
        if (typeof selected === 'object' && selected !== null && typeof selected.command === 'function') {
            return selected.command;
        }
        throw new Error('Pass a command function or module. There is no default command for this workflow.');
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

    function makeSession(input: {
        commandFn: AgentCommandFn;
        commandName: string;
        sessionId: SessionId;
        sessionOptions: PromptOptions;
        name: string | undefined;
        lifespan: SessionLifespan;
    }): AgentSession {
        const { commandFn, commandName, sessionId, sessionOptions, name, lifespan } = input;
        let deleted = false;
        const session: AgentSession = {
            command: commandName,
            sessionId,
            name,
            lifespan,
            resumed: false,
            async delete() {
                deleted = true;
                if (name !== undefined && namedSessions.get(name) === session) namedSessions.delete(name);
            },
            prompt(text, callOptions) {
                if (deleted) {
                    return Promise.reject(new Error(`Session "${name ?? sessionId}" was deleted.`));
                }
                return runAgentCall({
                    commandFn,
                    commandName,
                    prompt: text,
                    sessionId,
                    ...layerCallSettings(sessionOptions, callOptions),
                    timeoutMillis: callOptions?.timeoutMillis ?? sessionOptions.timeoutMillis,
                    label: resolvePromptLabel(text, sessionOptions, callOptions),
                });
            },
        };
        return session;
    }

    async function openSession(
        commandOrOptions?: AgentCommand | (SessionOptions & { command?: AgentCommand }),
        maybeOptions?: SessionOptions & { command?: AgentCommand },
    ): Promise<AgentSession> {
        const { command, options } = readSessionArgs(commandOrOptions, maybeOptions);
        const commandFn = resolveCommandFn(command);
        const commandName = typeof commandFn.commandName === 'string' && commandFn.commandName.length > 0
            ? commandFn.commandName
            : 'command';

        const { name, lifespan, fresh } = options;
        if (name !== undefined) {
            const open = namedSessions.get(name);
            if (open !== undefined && fresh !== true) {
                if (lifespan !== undefined && lifespan !== open.lifespan) {
                    throw new Error(`Session "${name}" is ${open.lifespan}; it cannot be opened as '${lifespan}'.`);
                }
                if (command !== undefined && open.command !== commandName) {
                    throw new Error(`Session "${name}" runs ${open.command}; it cannot be opened with ${commandName}.`);
                }
                return open;
            }
        }
        const session = makeSession({
            commandFn,
            commandName,
            sessionId: randomUUID(),
            sessionOptions: promptOptionsOnly(options),
            name,
            lifespan: lifespan ?? 'ephemeral',
        });
        if (name !== undefined) namedSessions.set(name, session);
        return session;
    }

    async function prompt(text: string, options?: PromptOptions): Promise<AgentResult> {
        const session = await openSession({ name: 'default' });
        return session.prompt(text, options);
    }

    const defaultAgent: Agent = {
        session: openSession,
        prompt,
    };

    const agent = createAgent
        ? createAgent({
            context,
            lumpVariables,
            projectRoot,
            workspacePath,
            runAgentCall,
            onScopeEnd: (callback) => {
                scopeEndCallbacks.push(callback);
            },
        })
        : defaultAgent;

    async function endScope(): Promise<void> {
        if (scopeEnded) return;
        scopeEnded = true;
        for (const callback of scopeEndCallbacks.splice(0)) {
            try {
                await callback();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                logger?.warn(`Ending the agent scope of context ${context.name} failed: ${message}`);
            }
        }
    }

    function log(message: string): void {
        logger?.info(message);
        emit({ kind: 'log', contextName: context.name, message });
    }

    return { agent, shell, signal, log, once, endScope };
}
