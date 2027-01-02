import type {
  AgentResult,
  CommandOutputEvent,
  Context,
  CreateAgentInput,
  ExtractAnswerFn,
  JsonObject,
  JsonSchemaValidatorFn,
  Logger,
  LumpVariables,
  ProjectRoot,
  SessionId,
  WorkspacePath,
} from '../../types';
import { buildRepairPrompt, normalizeAnswerFormat, type NormalizedAnswerFormat, parseAndValidateAnswer } from './answerFormat';
import type { CallStreamController, LiveCall } from './callStream';
import { defaultPromptLabel } from './defaultAgent';
import {
  abortError,
  mergeEnv,
  type ProcessOutcome,
  recordedSettings,
  runDescriptorCleanup,
  runRuntimeBinary,
} from './processRunner';

type RunAgentCall<V extends LumpVariables> = CreateAgentInput<V>['runAgentCall'];
type CallInput<V extends LumpVariables> = Parameters<RunAgentCall<V>>[0];
/** One process run of a call: Turn 1 or a repair turn. */
type Attempt = { prompt: string; label: string; timeoutMillis: number | undefined; answerSchema?: JsonObject };
/** undefined: the command skipped the prompt. */
type AttemptResult = { outcome: ProcessOutcome; answer: string } | undefined;

const SKIPPED_FORMAT_ERROR = 'Prompt was skipped (no command executed); cannot satisfy answerFormat.';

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

function processResult({ outcome, answer }: NonNullable<AttemptResult>): AgentResult {
  return outcome.succeeded
    ? { output: answer, succeeded: true, exitCode: outcome.exitCode, timedOut: false }
    : { output: answer, succeeded: false, exitCode: outcome.exitCode, timedOut: outcome.timedOut };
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
  validateJsonSchema?: JsonSchemaValidatorFn;
}): RunAgentCall<V> {
  const { context, lumpVariables, projectRoot, workspacePath, signal, logger, lumpName, stream, emit, emitEnd, recordCall } = deps;
  const promptsInFlight = new Set<SessionId>();

  async function runAttempt(callInput: CallInput<V>, attempt: Attempt): Promise<AttemptResult> {
    const call = stream.beginCall();
    let descriptor: Awaited<ReturnType<CallInput<V>['commandFn']>> | undefined;
    let outcome: ProcessOutcome | undefined;
    let started = false;

    try {
      descriptor = await callInput.commandFn({
        prompt: attempt.prompt,
        sessionId: callInput.sessionId,
        ...(callInput.model !== undefined ? { model: callInput.model } : {}),
        ...(callInput.extraArgs !== undefined ? { extraArgs: callInput.extraArgs } : {}),
        options: callInput.options ?? {},
        ...(attempt.answerSchema !== undefined ? { answerSchema: attempt.answerSchema } : {}),
        context,
        lumpVariables,
        projectRoot,
        workspacePath,
      });
      if (descriptor == null) return undefined;
      started = true;
      emit({
        kind: 'start',
        callId: call.id,
        contextName: context.name,
        executable: descriptor.executable,
        callKind: 'prompt',
        label: attempt.label,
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
        timeoutMillis: attempt.timeoutMillis,
        call,
        signal,
        logger,
        lumpName,
        contextName: context.name,
        stream,
      });
    } finally {
      await runDescriptorCleanup(descriptor, logger);
      stream.finishCall(call);
      if (started) emitEnd(call, outcome);
    }

    await recordCall({
      kind: 'prompt',
      label: attempt.label,
      command: callInput.commandName,
      prompt: attempt.prompt,
      outcome,
      sessionId: callInput.sessionId,
      settings: callInput,
    });
    if (outcome.aborted) throw abortError();
    return { outcome, answer: answerOutput(outcome, callInput.extractAnswer, logger) };
  }

  /** Turn 1, then in-session repair turns while an exit-0 answer mismatches and retries and time remain. */
  async function runFormatted(callInput: CallInput<V>, format: NormalizedAnswerFormat, label: string): Promise<AgentResult<unknown>> {
    const deadline = callInput.timeoutMillis === undefined ? undefined : Date.now() + callInput.timeoutMillis;
    const attempt: Attempt = { prompt: callInput.prompt, label, timeoutMillis: callInput.timeoutMillis, answerSchema: format.answerSchema };
    for (let retry = 0; ; retry++) {
      const ran = await runAttempt(callInput, attempt);
      if (ran === undefined) return { output: '', error: SKIPPED_FORMAT_ERROR, succeeded: false, exitCode: 0, timedOut: false };
      if (!ran.outcome.succeeded) return processResult(ran);
      const checked = await parseAndValidateAnswer(ran.answer, format);
      if (checked.success) return { output: checked.data, succeeded: true, exitCode: 0, timedOut: false };
      const remaining = deadline === undefined ? undefined : deadline - Date.now();
      if (retry >= format.retries || signal.aborted || (remaining !== undefined && remaining <= 0)) {
        return { output: ran.answer, error: checked.data, succeeded: false, exitCode: 0, timedOut: false };
      }
      attempt.prompt = buildRepairPrompt(checked.data, format.answerSchema);
      attempt.label = `${label} (format retry ${retry + 1}/${format.retries})`;
      attempt.timeoutMillis = remaining;
    }
  }

  return async function runAgentCall(callInput): Promise<AgentResult<unknown>> {
    if (signal.aborted) throw abortError();
    const format = callInput.answerFormat === undefined
      ? undefined
      : normalizeAnswerFormat(callInput.answerFormat, deps.validateJsonSchema);
    if (promptsInFlight.has(callInput.sessionId)) {
      throw new Error(`Session ${callInput.sessionId} is already running a prompt.`);
    }
    promptsInFlight.add(callInput.sessionId);
    const label = callInput.label ?? defaultPromptLabel(callInput.prompt);
    try {
      if (format !== undefined) return await runFormatted(callInput, format, label);
      const ran = await runAttempt(callInput, { prompt: callInput.prompt, label, timeoutMillis: callInput.timeoutMillis });
      return ran === undefined ? { output: '', succeeded: true, exitCode: 0, timedOut: false } : processResult(ran);
    } finally {
      promptsInFlight.delete(callInput.sessionId);
    }
  };
}
