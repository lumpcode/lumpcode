import type {
  CommandDescriptor,
  JsonObject,
  Logger,
} from '../../types';
import { detectSystemdScope, systemdScopeUnitName } from '../../utils';
import { execBinary } from '../execBinary';
import type { CallStreamController, LiveCall } from './callStream';

/** Node fires a longer timer delay after 1 ms (`AbortSignal.timeout` throws above 2^32 - 1). */
export const MAX_TIMEOUT_MILLIS = 2_147_483_647;

export type ProcessOutcome = {
  output: string;
  succeeded: boolean;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
};

export function abortError(): Error {
  const error = new Error('Process aborted');
  error.name = 'AbortError';
  return error;
}

export function mergeEnv(
  descriptorEnv?: Record<string, string>,
  optionEnv?: Record<string, string>,
): NodeJS.ProcessEnv | undefined {
  if (descriptorEnv === undefined && optionEnv === undefined) return undefined;
  return { ...process.env, ...descriptorEnv, ...optionEnv };
}

export function shellCommandText(command: string | CommandDescriptor): string {
  if (typeof command === 'string') return command;
  return [command.executable, ...command.args].join(' ');
}

/** model / extraArgs / options to record, each only when set. */
export function recordedSettings(settings: { model?: string; extraArgs?: string[]; options?: JsonObject }): {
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

export async function runRuntimeBinary(input: {
  executable: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMillis?: number;
  call: LiveCall;
  signal: AbortSignal;
  logger: Logger | undefined;
  lumpName: string | undefined;
  contextName: string;
  stream: CallStreamController;
}): Promise<ProcessOutcome> {
  const { executable, args, cwd, env, timeoutMillis, call, signal, logger, lumpName, contextName, stream } = input;
  const scopeSupport = await detectSystemdScope();
  const execResult = await execBinary({
    binaryPath: executable,
    args,
    cwd,
    timeoutMillis: timeoutMillis ?? MAX_TIMEOUT_MILLIS,
    stdio: ['inherit', 'pipe', 'pipe'],
    signal,
    logger,
    isolation: scopeSupport.available
      ? {
          kind: 'systemdScope',
          unitName: systemdScopeUnitName({ lumpName, contextName }),
        }
      : { kind: 'processGroup' },
    ...(env !== undefined ? { env } : {}),
    onChunk: ({ stream: outputStream, chunk }) => {
      stream.pushChunk(call, {
        kind: 'chunk',
        callId: call.id,
        contextName,
        stream: outputStream,
        chunk,
      });
    },
  });

  const output = `${execResult.data.stdout ?? ''}${execResult.data.stderr ?? ''}`;
  if (signal.aborted || (!execResult.success && execResult.data.reason === 'aborted')) {
    return { output, succeeded: false, exitCode: null, timedOut: false, aborted: true };
  }
  if (!execResult.success && execResult.data.reason === 'timeout') {
    return { output, succeeded: false, exitCode: null, timedOut: true, aborted: false };
  }
  if (!execResult.success) {
    return { output, succeeded: false, exitCode: execResult.data.code ?? null, timedOut: false, aborted: false };
  }
  return { output, succeeded: true, exitCode: 0, timedOut: false, aborted: false };
}
