import type { AgentCommandFn } from './AgentCommand';
import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { SessionId } from './SessionId';

/** An agent command function, or any object with one as `command` (a command module). */
export type AgentCommandSource<Options extends JsonObject = JsonObject> =
    | AgentCommandFn<Options>
    | { command: AgentCommandFn<Options> };

/** A preset tag ('claude-code', 'cursor', a custom preset), a command function or a command module. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AgentCommand = string | AgentCommandSource<any>;

export interface PromptOptions<Options extends JsonObject = JsonObject> {
    /** Overrides the session's model. */
    model?: string;
    /** Overrides the session's extraArgs. */
    extraArgs?: string[];
    /** Overrides the session's options, per top-level key. */
    options?: Partial<Options>;
    /** This call only. Omitted: the rest of the workflow's time. */
    timeoutMillis?: number;
    /** Logs, history, transcript. Default: first prompt line, 60 chars. */
    label?: string;
}

export interface SessionOptions<Options extends JsonObject = JsonObject> extends PromptOptions<Options> {
    /** The agent's real session id. Omitted: a new session. */
    sessionId?: SessionId;
}

export interface AgentResult {
    output: string;
    succeeded: boolean;
    exitCode: number | null;
    timedOut: boolean;
}

export interface AgentSession<Options extends JsonObject = JsonObject> {
    /** Preset tag, or the command function's commandName. */
    readonly command: string;
    readonly sessionId: SessionId;
    /** Settings layer: (host lump level →) session → this call. */
    prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>;
}

/** `Options` types the default command only (`prompt`, `session()` without a command); explicit commands keep their own rule. */
export interface Agent<Options extends JsonObject = JsonObject> {
    /** Explicit command function or module; its Options type the session. */
    session<Options extends JsonObject>(
        command: AgentCommandSource<Options>,
        options?: SessionOptions<NoInfer<Options>>,
    ): Promise<AgentSession<Options>>;
    /** Explicit tag. Needs a host createAgent. */
    session<Options extends JsonObject = JsonObject>(
        command: string,
        options?: SessionOptions<Options>,
    ): Promise<AgentSession<Options>>;
    /** options.command as a function or module. */
    session<Options extends JsonObject>(
        options: SessionOptions<NoInfer<Options>> & { command: AgentCommandSource<Options> },
    ): Promise<AgentSession<Options>>;
    /** options.command as a tag (or a value that may be undefined): JsonObject unless named. */
    session<TagOptions extends JsonObject = JsonObject>(
        options: SessionOptions<TagOptions> & { command: string | undefined },
    ): Promise<AgentSession<TagOptions>>;
    /** Default command: typed by the agent's Options. */
    session(options?: SessionOptions<Options> & { command?: undefined }): Promise<AgentSession<Options>>;
    /** The default command's default session, typed by the agent's Options. */
    prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>;
}

export interface CreateAgentInput<V extends LumpVariables = LumpVariables> {
    context: Context;
    lumpVariables: V;
    projectRoot: string;
    workspacePath: string;
    /** One agent call through the executor, with settings already layered. */
    runAgentCall(input: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        commandFn: AgentCommandFn<any>;
        commandName: string;
        prompt: string;
        sessionId: SessionId;
        model?: string;
        extraArgs?: string[];
        options?: JsonObject;
        timeoutMillis?: number;
        label?: string;
    }): Promise<AgentResult>;
}
