import type {
  AgentResult,
  CommandOutputEvent,
  Context,
  CreateAgentInput,
  ExtractAnswerFn,
  JsonObject,
  Logger,
  LumpVariables,
  ProjectRoot,
  SessionId,
  WorkspacePath,
} from '../../types';
import type { CallStreamController, LiveCall } from './callStream';
import { defaultPromptLabel } from './defaultAgent';
import { abortError, mergeEnv, type ProcessOutcome, recordedSettings, runRuntimeBinary } from './processRunner';

type RunAgentCall<V extends LumpVariables> = CreateAgentInput<V>['runAgentCall'];

type RecordPromptCall = (entry: {
  kind: 'prompt';
  label: string;
  command: string;
  prompt: string;
  outcome: ProcessOutcome;
  sessionId: SessionId;
  settings: { model?: string; extraArgs?: string[]; options?: JsonObject };
}) => Promise<void>;

/** The extracted answer of a succeeded call, or its raw output when there is no usable answer. */
function answerOutput(outcome: ProcessOutcome, extractAnswer: ExtractAnswerFn | undefined, logger: Logger | undefined): string {
  if (!outcome.succeeded || extractAnswer === undefined) return outcome.output;
  const warn = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    logger?.warn(`Extracting the agent answer failed; returning the raw output: ${message}`);
  };
  try {
    const answer: unknown = extractAnswer({ stdout: outcome.stdout, stderr: outcome.stderr });
    // An untyped async extractor must not reject unhandled: hosts exit on unhandledRejection.
    if (answer instanceof Promise) answer.catch(warn);
    return typeof answer === 'string' ? answer : outcome.output;
  } catch (error) {
    warn(error);
    return outcome.output;
  }
}

export function createRunAgentCall<V extends LumpVariables>(deps: {
  context: Context;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  signal: AbortSignal;
  logger: Logger | undefined;
  lumpName: string | undefined;
  stream: CallStreamController;
  emit: (event: CommandOutputEvent) => void;
  emitEnd: (call: LiveCall, outcome: ProcessOutcome | undefined) => void;
  recordCall: RecordPromptCall;
}): RunAgentCall<V> {
  const { context, lumpVariables, projectRoot, workspacePath, signal, logger, lumpName, stream, emit, emitEnd, recordCall } = deps;
  const promptsInFlight = new Set<SessionId>();

  return async function runAgentCall(callInput): Promise<AgentResult> {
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

      if (descriptor == null) {
        return { output: '', succeeded: true, exitCode: 0, timedOut: false };
      }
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
    } finally {
      stream.finishCall(call);
      promptsInFlight.delete(callInput.sessionId);
      if (started) emitEnd(call, outcome);
    }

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
      output: answerOutput(outcome, callInput.extractAnswer, logger),
      succeeded: outcome.succeeded,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
    };
  };
}
