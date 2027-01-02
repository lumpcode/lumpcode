import { randomUUID } from 'node:crypto';

import type {
  Agent,
  AgentCommand,
  AgentCommandFn,
  AgentResult,
  AgentSession,
  CreateAgentInput,
  ExtractAnswerFn,
  JsonObject,
  LumpVariables,
  PromptOptions,
  SessionId,
  SessionLifespan,
  SessionOptions,
} from '../../types';
import { isSessionId } from '../../utils';

const PROMPT_LABEL_MAX = 60;

type CallSettings = {
  model?: string;
  extraArgs?: string[];
  options: JsonObject;
};

export function defaultPromptLabel(text: string): string {
  const firstLine = text.split('\n')[0] ?? '';
  return firstLine.slice(0, PROMPT_LABEL_MAX);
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

function readSessionArgs(
  commandOrOptions?: AgentCommand | (SessionOptions & { command?: AgentCommand }),
  maybeOptions?: SessionOptions & { command?: AgentCommand },
): { command?: AgentCommand; options: SessionOptions } {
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

function resolveCommand(
  explicit: AgentCommand | undefined,
  defaultCommand: AgentCommand | undefined,
): { commandFn: AgentCommandFn; extractAnswer?: ExtractAnswerFn } {
  const selected = explicit !== undefined ? explicit : defaultCommand;
  if (typeof selected === 'string') {
    throw new Error(
      `Command tags like "${selected}" need a host that resolves them (the Lumpcode CLI); pass a command function or module.`,
    );
  }
  if (typeof selected === 'function') return { commandFn: selected };
  if (typeof selected === 'object' && selected !== null && typeof selected.command === 'function') {
    const { extractAnswer } = selected;
    return { commandFn: selected.command, ...(typeof extractAnswer === 'function' ? { extractAnswer } : {}) };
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

export function createDefaultAgent<V extends LumpVariables>(input: {
  defaultCommand: AgentCommand | undefined;
  runAgentCall: CreateAgentInput<V>['runAgentCall'];
}): Agent {
  const { defaultCommand, runAgentCall } = input;
  const namedSessions = new Map<string, AgentSession>();

  function makeSession(sessionInput: {
    commandFn: AgentCommandFn;
    extractAnswer: ExtractAnswerFn | undefined;
    commandName: string;
    sessionId: SessionId;
    sessionOptions: PromptOptions;
    name: string | undefined;
    lifespan: SessionLifespan;
  }): AgentSession {
    const { commandFn, extractAnswer, commandName, sessionId, sessionOptions, name, lifespan } = sessionInput;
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
      prompt: ((text: string, callOptions?: PromptOptions) => {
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
          ...(extractAnswer !== undefined ? { extractAnswer } : {}),
          ...(callOptions?.answerFormat !== undefined ? { answerFormat: callOptions.answerFormat } : {}),
        });
      }) as AgentSession['prompt'],
    };
    return session;
  }

  async function openSession(
    commandOrOptions?: AgentCommand | (SessionOptions & { command?: AgentCommand }),
    maybeOptions?: SessionOptions & { command?: AgentCommand },
  ): Promise<AgentSession> {
    const { command, options } = readSessionArgs(commandOrOptions, maybeOptions);
    const { commandFn, extractAnswer } = resolveCommand(command, defaultCommand);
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
    const sessionId = randomUUID();
    if (!isSessionId(sessionId)) {
      throw new Error(`Invalid session id generated: ${JSON.stringify(sessionId)}`);
    }
    const session = makeSession({
      commandFn,
      extractAnswer,
      commandName,
      sessionId,
      sessionOptions: promptOptionsOnly(options),
      name,
      lifespan: lifespan ?? 'ephemeral',
    });
    if (name !== undefined) namedSessions.set(name, session);
    return session;
  }

  async function prompt(text: string, options?: PromptOptions): Promise<AgentResult<unknown>> {
    const session = await openSession({ name: 'default' });
    return session.prompt(text, options);
  }

  return { session: openSession, prompt: prompt as Agent['prompt'] };
}
