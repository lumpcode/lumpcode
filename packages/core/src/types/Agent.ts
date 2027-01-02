import type { AgentCommandFn, ExtractAnswerFn } from './AgentCommand';
import type { AnswerFormat, StandardJsonSchema } from './AnswerFormat';
import type { Context } from './Context';
import type { JsonObject, JsonValue } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { SessionId } from './SessionId';
import type { ProjectRoot, WorkspacePath } from './Tagged';

/** An agent command function, or any object with one as `command` (a command module). */
export type AgentCommandSource<Options extends JsonObject = JsonObject> =
  | AgentCommandFn<Options>
  | { command: AgentCommandFn<Options>; extractAnswer?: ExtractAnswerFn };

/** A preset tag ('claude-code', 'grok', a custom preset), a command function or a command module. */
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
  /** This call only: parse the answer as JSON, validate it, and repair mismatches in-session. */
  answerFormat?: AnswerFormat;
}

/** What a session fixes for its prompts: every prompt option but the call-only `answerFormat`. */
type BasePromptOptions<Options extends JsonObject = JsonObject> = Omit<PromptOptions<Options>, 'answerFormat'>;

/** How long a session lives. 'global' is reserved for a later version. */
export type SessionLifespan = 'ephemeral' | 'context';

/** Get or create a session by name. */
export interface NamedSessionOptions<Options extends JsonObject = JsonObject> extends BasePromptOptions<Options> {
  /** Unique per (lump, context). 'default' is the agent.prompt() session. */
  name: string;
  /** Used when the session is created. Default 'ephemeral'. Another value than an existing session's fails. */
  lifespan?: SessionLifespan;
  /** 'context' only. Default 30. On a resumed session, replaces the recorded value. */
  maxIdleDays?: number;
  /** Delete any existing session with this name first. */
  fresh?: boolean;
}

/** A new ephemeral session on every call. */
export interface AnonymousSessionOptions<Options extends JsonObject = JsonObject> extends BasePromptOptions<Options> {
  name?: undefined;
  lifespan?: never;
  maxIdleDays?: never;
  fresh?: never;
}

export type SessionOptions<Options extends JsonObject = JsonObject> =
  | NamedSessionOptions<Options>
  | AnonymousSessionOptions<Options>;

/** `output` is `T` on success; on failure the raw last answer, with `error` when it did not match `answerFormat`. */
export type AgentResult<T = string> =
  | { output: T; succeeded: true; exitCode: number | null; timedOut: false }
  | { output: string; error?: string; succeeded: false; exitCode: number | null; timedOut: boolean };

export interface AgentSession<Options extends JsonObject = JsonObject> {
  /** Preset tag, or the command function's commandName. */
  readonly command: string;
  /** The agent's own id, from createSession: readable, never an input. A getter: a context handle whose session was deleted continues in a new one. */
  readonly sessionId: SessionId;
  /** undefined: anonymous. */
  readonly name: string | undefined;
  readonly lifespan: SessionLifespan;
  /** true: a session recorded by an earlier scope was picked up. */
  readonly resumed: boolean;
  /**
     * Settings layer: (host lump level →) session → this call.
     * Throws when the context name now belongs to a newer session, or after delete().
     * An `answerFormat` types the succeeded `output`.
     */
  prompt<T = JsonValue>(
    text: string,
    options: BasePromptOptions<Options> & { answerFormat: AnswerFormat<StandardJsonSchema<T> | JsonObject> },
  ): Promise<AgentResult<T>>;
  prompt(text: string, options?: BasePromptOptions<Options> & { answerFormat?: undefined }): Promise<AgentResult>;
  prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult<unknown>>;
  /** Deletes the session now: record and agent data. */
  delete(): Promise<void>;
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
  prompt<T = JsonValue>(
    text: string,
    options: BasePromptOptions<Options> & { answerFormat: AnswerFormat<StandardJsonSchema<T> | JsonObject> },
  ): Promise<AgentResult<T>>;
  prompt(text: string, options?: BasePromptOptions<Options> & { answerFormat?: undefined }): Promise<AgentResult>;
  prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult<unknown>>;
}

export interface CreateAgentInput<V extends LumpVariables = LumpVariables> {
  context: Context;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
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
    /** Applied to a succeeded call's stdout / stderr to fill `AgentResult.output`. */
    extractAnswer?: ExtractAnswerFn;
    answerFormat?: AnswerFormat;
  }): Promise<AgentResult<unknown>>;
  /**
     * Registers a callback run once when the agent's scope ends. Core ends a workflow's scope
     * after the workflow settles (return, throw, abort, timeout), before commit and push;
     * followup defines its own scopes. Errors are logged, never fail the context.
     */
  onScopeEnd(callback: () => Promise<void>): void;
}
