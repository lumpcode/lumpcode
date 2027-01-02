import type {
  CommandDescriptor,
  JsonObject,
  Logger,
} from '../../types';
import { detectSystemdScope, systemdScopeUnitName } from '../../utils';
import { execBinary, MAX_TIMER_DELAY_MS } from '../execBinary';
import type { CallStreamController, LiveCall } from './callStream';

export type ProcessOutcome = {
  /** `stdout + stderr`. */
  output: string;
  stdout: string;
  stderr: string;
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

/** Runs a descriptor's `cleanup` once its process settled; a throw is logged, never rethrown. */
export async function runDescriptorCleanup(
  descriptor: CommandDescriptor | null | undefined | void,
  logger: Logger | undefined,
): Promise<void> {
  if (!descriptor?.cleanup) return;
  try {
    await descriptor.cleanup();
  } catch (error) {
    logger?.warn(`Cleaning up after ${descriptor.executable} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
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
    timeoutMillis: timeoutMillis ?? MAX_TIMER_DELAY_MS,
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

  const stdout = execResult.data.stdout ?? '';
  const stderr = execResult.data.stderr ?? '';
  const streams = { output: `${stdout}${stderr}`, stdout, stderr };
  if (signal.aborted || (!execResult.success && execResult.data.reason === 'aborted')) {
    return { ...streams, succeeded: false, exitCode: null, timedOut: false, aborted: true };
  }
  if (!execResult.success && execResult.data.reason === 'timeout') {
    return { ...streams, succeeded: false, exitCode: null, timedOut: true, aborted: false };
  }
  if (!execResult.success) {
    return { ...streams, succeeded: false, exitCode: execResult.data.code ?? null, timedOut: false, aborted: false };
  }
  return { ...streams, succeeded: true, exitCode: 0, timedOut: false, aborted: false };
}
