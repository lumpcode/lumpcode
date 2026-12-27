import type {
  Agent,
  AgentCommand,
  AgentResult,
  CommandDescriptor,
  CommandOutputEvent,
  Context,
  CreateAgentInput,
  HistoryEntry,
  JsonObject,
  Logger,
  LumpVariables,
  ProjectRoot,
  SessionId,
  Shell,
  ShellOptions,
  ShellResult,
  WorkspacePath,
} from '../../types';
import { MAX_TIMER_DELAY_MS } from '../execBinary';
import { createCallStreamController, type LiveCall } from './callStream';
import { createDefaultAgent, defaultPromptLabel } from './defaultAgent';
import {
  abortError,
  mergeEnv,
  type ProcessOutcome,
  recordedSettings,
  runRuntimeBinary,
  shellCommandText,
} from './processRunner';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

export type CreateWorkflowRuntimeInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
> = {
  context: Context;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  /** Default command for `agent.session()`: a function or a `{ command }` module. A string tag fails at call time. */
  command?: AgentCommand;
  /** Whole-workflow timeout. Omitted: 2 hours. `null`: no runtime-wide deadline (followups). */
  timeoutMillis?: number | null;
  /** Run abort signal (Ctrl-C, worker stop, watchdog). */
  signal?: AbortSignal;
  onCommandOutput?: (event: CommandOutputEvent) => void;
  logger?: Logger;
  createAgent?: (input: CreateAgentInput<V>) => Agent;
  /**
   * Replaces `AbortSignal.timeout` for the workflow deadline.
   * Called once with `timeoutMillis ?? 2 hours` (not called when `timeoutMillis` is `null`).
   */
  createTimeoutSignal?: (timeoutMillis: number) => AbortSignal;
  /** Names the per-call systemd scope when one is available. */
  lumpName?: string;
  onHistoryEntry?: (entry: HistoryEntry<V, RV>) => Promise<void> | void;
};

export type WorkflowRuntime = {
  agent: Agent;
  shell: Shell;
  /** Bound to the run signal and the workflow timeout. */
  signal: AbortSignal;
  log: (message: string) => void;
  /** Runs the `onScopeEnd` callbacks once, in registration order; a throw is logged, never rethrown. */
  endScope: () => Promise<void>;
};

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
  } = input;

  const timeoutSignal = timeoutMillis === null
    ? undefined
    : (createTimeoutSignal ?? ((millis: number) => AbortSignal.timeout(millis)))(Math.min(timeoutMillis ?? TWO_HOURS_MS, MAX_TIMER_DELAY_MS));
  const signals = [runSignal, timeoutSignal].filter((s): s is AbortSignal => s !== undefined);
  const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);

  const promptsInFlight = new Set<SessionId>();
  const scopeEndCallbacks: Array<() => Promise<void>> = [];
  let scopeEnded = false;

  const emit = (event: CommandOutputEvent): void => {
    onCommandOutput?.(event);
  };
  const stream = createCallStreamController(emit);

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

  function emitEnd(call: LiveCall, outcome: ProcessOutcome | undefined): void {
    emit({
      kind: 'end',
      callId: call.id,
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
    const call = stream.beginCall();

    emit({ kind: 'start', callId: call.id, contextName: context.name, executable, callKind: 'shell', label, lumpVariables });

    let outcome: ProcessOutcome | undefined;
    try {
      outcome = await runRuntimeBinary({
        executable,
        args,
        cwd: options?.cwd ?? workspacePath,
        env: mergeEnv(descriptorEnv, options?.env),
        timeoutMillis: options?.timeoutMillis,
        call,
        signal,
        logger,
        lumpName,
        contextName: context.name,
        stream,
      });
    } finally {
      stream.finishCall(call);
      emitEnd(call, outcome);
    }

    if (!outcome) throw abortError();
    await recordCall({ kind: 'shell', label, command: commandText, prompt: '', outcome });
    if (outcome.aborted) throw abortError();
    return {
      output: outcome.output,
      succeeded: outcome.succeeded,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
    };
  }

  async function runAgentCall(
    callInput: Parameters<CreateAgentInput<V>['runAgentCall']>[0],
  ): Promise<AgentResult> {
    if (signal.aborted) throw abortError();
    if (promptsInFlight.has(callInput.sessionId)) {
      throw new Error(`Session ${callInput.sessionId} is already running a prompt.`);
    }
    promptsInFlight.add(callInput.sessionId);

    const call = stream.beginCall();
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
          callId: call.id,
          contextName: context.name,
          executable: descriptor.executable,
          callKind: 'prompt',
          label,
          sessionId: callInput.sessionId,
          commandName: callInput.commandName,
          lumpVariables,
          ...recordedSettings(callInput),
        });
        outcome = await runRuntimeBinary({
          executable: descriptor.executable,
          args: descriptor.args,
          cwd: workspacePath,
          env: mergeEnv(descriptor.env, undefined),
          timeoutMillis: callInput.timeoutMillis,
          call,
          signal,
          logger,
          lumpName,
          contextName: context.name,
          stream,
        });
      } else {
        outcome = { output: '', succeeded: true, exitCode: 0, timedOut: false, aborted: false };
      }
    } finally {
      stream.finishCall(call);
      promptsInFlight.delete(callInput.sessionId);
      if (started) emitEnd(call, outcome);
    }

    if (!outcome) throw abortError();
    if (started) {
      await recordCall({
        kind: 'prompt',
        label,
        command: callInput.commandName,
        prompt: callInput.prompt,
        outcome,
        sessionId: callInput.sessionId,
        settings: callInput,
      });
    }
    if (outcome.aborted) throw abortError();
    return {
      output: outcome.output,
      succeeded: outcome.succeeded,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
    };
  }

  const shell: Shell = (command, options) => runShell(command, options);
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
    : createDefaultAgent({ defaultCommand, runAgentCall });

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

  return { agent, shell, signal, log, endScope };
}
