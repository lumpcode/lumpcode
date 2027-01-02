import type {
  AgentCommand,
  AgentCommandFn,
  AgentSession,
  CreateAgentInput,
  PromptOptions,
  SessionId,
  SessionLifespan,
  SessionOptions,
} from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import { type AgentCallSettingsLayer, resolveAgentCallSettings } from '../resolveAgentCallSettings';

export type LoadCliCommandModule = (commandName: string) => Promise<AgentCommandModule>;

export const DEFAULT_MAX_IDLE_DAYS = 30;
const PROMPT_LABEL_MAX = 60;
const LIFESPANS: readonly SessionLifespan[] = ['ephemeral', 'context'];

export type PreparedCommand = {
  commandFn: AgentCommandFn;
  commandName: string;
  /** A tag (preset or `.lumpcode/commands` module): a later process can load it. */
  loadable: boolean;
  createSession?: AgentCommandModule['createSession'];
  sessionExists?: AgentCommandModule['sessionExists'];
  deleteSession?: AgentCommandModule['deleteSession'];
  extractAnswer?: AgentCommandModule['extractAnswer'];
};

/** What a session handle knows; `sessionId` changes when a deleted context session continues in a new one. */
export type HandleState = {
  prepared: PreparedCommand;
  sessionId: SessionId;
  name: string | undefined;
  lifespan: SessionLifespan;
  maxIdleDays?: number;
  sessionOptions: PromptOptions;
  deleted: boolean;
};

export type Handle = { session: AgentSession; state: HandleState };

export type SessionArgs = SessionOptions & { command?: AgentCommand };

export function commandNameOf(commandFn: AgentCommandFn): string {
  return typeof commandFn.commandName === 'string' && commandFn.commandName.length > 0
    ? commandFn.commandName
    : 'command';
}

export function preparedFrom(mod: AgentCommandModule, commandName: string, loadable: boolean): PreparedCommand {
  return {
    commandFn: mod.command,
    commandName,
    loadable,
    ...(mod.createSession !== undefined ? { createSession: mod.createSession } : {}),
    ...(mod.sessionExists !== undefined ? { sessionExists: mod.sessionExists } : {}),
    ...(mod.deleteSession !== undefined ? { deleteSession: mod.deleteSession } : {}),
    ...(mod.extractAnswer !== undefined ? { extractAnswer: mod.extractAnswer } : {}),
  };
}

export function moduleOf(prepared: PreparedCommand): AgentCommandModule {
  return {
    command: prepared.commandFn,
    ...(prepared.deleteSession !== undefined ? { deleteSession: prepared.deleteSession } : {}),
  };
}

export function resolvePromptLabel(
  text: string,
  sessionOptions: PromptOptions,
  callOptions?: PromptOptions,
): string {
  if (callOptions?.label !== undefined) return callOptions.label;
  if (sessionOptions.label !== undefined) return sessionOptions.label;
  const firstLine = text.split('\n')[0] ?? '';
  return firstLine.slice(0, PROMPT_LABEL_MAX);
}

/** One prompt's `runAgentCall` input: settings layered lump → session → call; `answerFormat` is the call's only. */
export function promptCallInput(input: {
  state: HandleState;
  text: string;
  callOptions: PromptOptions | undefined;
  lump: AgentCallSettingsLayer;
}): Parameters<CreateAgentInput['runAgentCall']>[0] {
  const { state, text, callOptions, lump } = input;
  const { prepared, sessionOptions } = state;
  const timeoutMillis = callOptions?.timeoutMillis ?? sessionOptions.timeoutMillis;
  return {
    commandFn: prepared.commandFn,
    commandName: prepared.commandName,
    prompt: text,
    sessionId: state.sessionId,
    ...resolveAgentCallSettings({ lump, session: sessionOptions, call: callOptions }),
    ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
    label: resolvePromptLabel(text, sessionOptions, callOptions),
    ...(prepared.extractAnswer !== undefined ? { extractAnswer: prepared.extractAnswer } : {}),
    ...(callOptions?.answerFormat !== undefined ? { answerFormat: callOptions.answerFormat } : {}),
  };
}

export function readSessionArgs(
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
export function validateSessionOptions(options: SessionOptions): void {
  const { name, lifespan, maxIdleDays, fresh, answerFormat } = options as {
    name?: unknown;
    lifespan?: unknown;
    maxIdleDays?: unknown;
    fresh?: unknown;
    answerFormat?: unknown;
  };
  if (answerFormat !== undefined) {
    throw new Error('answerFormat is call-only: pass it to session.prompt(), not agent.session().');
  }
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

export function promptOptionsOnly(options: SessionOptions): PromptOptions {
  return {
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.options !== undefined ? { options: options.options } : {}),
    ...(options.extraArgs !== undefined ? { extraArgs: options.extraArgs } : {}),
    ...(options.timeoutMillis !== undefined ? { timeoutMillis: options.timeoutMillis } : {}),
    ...(options.label !== undefined ? { label: options.label } : {}),
  };
}
