import type { CommandOutputEvent, Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { OutputDetail } from '../../types/OutputDetail';
import type { PresentOutputFn } from '../../types/PresentOutputFn';
import { resolveOutputDetail } from './resolveOutputDetail';

function formatWorkflowCallHeader(event: Extract<CommandOutputEvent, { kind: 'start' }>): string {
  const label = event.label ?? '';
  if (event.callKind === 'shell') {
    return `── ${event.contextName} · shell · ${label} ──\n`;
  }
  const command = event.commandName ?? event.executable;
  const sessionPrefix = (event.sessionId ?? '').slice(0, 8);
  return `── ${event.contextName} · prompt · ${label} (${command}, session ${sessionPrefix}…) ──\n`;
}

function formatWorkflowEnd(event: Extract<CommandOutputEvent, { kind: 'workflowEnd' }>): string {
  const status = event.result.succeeded ? 'succeeded' : 'failed';
  const pushed = event.result.push ? 'pushed' : 'not pushed';
  const message = event.result.message ?? '';
  return `══ ${event.contextName} · workflow: ${status}, ${pushed} · "${message}" ══\n`;
}

type LiveCall = { header: string; presenter?: PresentOutputFn; outputDetail: OutputDetail };

export function createLiveStepOutput({
  write,
  logger,
}: {
  lumpName: string;
  write: (text: string) => void;
  logger: Pick<Logger, 'warn'>;
}): {
  onCommandOutput: (event: CommandOutputEvent) => void;
  setCommandModules: (modules: ReadonlyMap<string, AgentCommandModule>) => void;
} {
  let modules: ReadonlyMap<string, AgentCommandModule> = new Map();
  /** By `callId`: parallel calls start together, then each one's output comes when it ends. */
  const calls = new Map<number | undefined, LiveCall>();
  /** The call whose header the output is under. */
  let labelled: LiveCall | undefined;

  // A call can stop mid-line (Grok streams token chunks and closes the line at its `end`
  // event, which a timeout or a signal never lets it send): markers start on their own line.
  let lineOpen = false;

  const safeWrite = (text: string) => {
    if (!text) return;
    lineOpen = !text.endsWith('\n');
    try {
      write(text);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`Failed to write live step output: ${message}`);
    }
  };

  const writeMarker = (text: string) => safeWrite(lineOpen ? `\n${text}` : text);

  /** Writes the call's header again when the output above belongs to another call. */
  const enter = (call: LiveCall) => {
    if (labelled !== call) writeMarker(call.header);
    labelled = call;
  };

  function startPresenter(event: Extract<CommandOutputEvent, { kind: 'start' }>): Pick<LiveCall, 'presenter' | 'outputDetail'> {
    const factory = event.callKind === 'shell' || !event.commandName ? undefined : modules.get(event.commandName)?.presentOutput;
    if (!factory) return { outputDetail: 'loud' };
    const options = event.options ?? {};
    const outputDetail = resolveOutputDetail({ options, logger });
    try {
      const presenter = factory({
        lumpVariables: event.lumpVariables ?? {},
        options,
        contextName: event.contextName,
        executable: event.executable,
        ...(event.commandName !== undefined ? { commandName: event.commandName } : {}),
      });
      return { presenter, outputDetail };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`presentOutput failed to start: ${message}`);
      return { outputDetail };
    }
  }

  const onCommandOutput = (event: CommandOutputEvent) => {
    if (event.kind === 'log') {
      writeMarker(`· log: ${event.message}\n`);
      return;
    }

    if (event.kind === 'workflowEnd') {
      writeMarker(formatWorkflowEnd(event));
      return;
    }

    if (event.kind === 'start') {
      const call: LiveCall = { header: formatWorkflowCallHeader(event), ...startPresenter(event) };
      calls.set(event.callId, call);
      enter(call);
      return;
    }

    if (event.kind === 'end') {
      const call = calls.get(event.callId);
      calls.delete(event.callId);
      if (event.succeeded === false) {
        if (call) enter(call);
        writeMarker(event.timedOut ? '✗ timed out\n' : `✗ exit ${event.exitCode}\n`);
      }
      return;
    }

    if (event.kind !== 'chunk') {
      return;
    }

    const call = calls.get(event.callId);
    if (call) enter(call);
    if (!call?.presenter) {
      safeWrite(event.chunk);
      return;
    }

    try {
      const presented = call.presenter({
        stream: event.stream,
        chunk: event.chunk,
        outputDetail: call.outputDetail,
      });
      if (typeof presented === 'string') safeWrite(presented);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`presentOutput failed: ${message}`);
      safeWrite(event.chunk);
    }
  };

  return {
    onCommandOutput,
    setCommandModules: (next) => {
      modules = next;
    },
  };
}
