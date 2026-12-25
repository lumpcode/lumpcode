import type { CommandOutputEvent } from '../../types';

/**
 * A call that stays alone streams. Hold its first chunks briefly so a second
 * call started while this one is still producing keeps the two outputs
 * unmixed; parallel calls then flush per call, in the order they finish.
 */
const SOLE_CALL_STREAM_DELAY_MS = 400;

export type LiveCall = {
  /** The `callId` of the call's events, unique per runtime. */
  id: number;
  overlapped: boolean;
  streaming: boolean;
  settled: boolean;
  bufferedChunks: CommandOutputEvent[];
  promoteTimer?: ReturnType<typeof setTimeout>;
};

export type CallStreamController = {
  beginCall: () => LiveCall;
  pushChunk: (call: LiveCall, event: CommandOutputEvent) => void;
  finishCall: (call: LiveCall) => void;
};

export function createCallStreamController(
  emit: (event: CommandOutputEvent) => void,
): CallStreamController {
  const liveCalls = new Set<LiveCall>();
  let lastCallId = 0;

  function beginCall(): LiveCall {
    const call: LiveCall = {
      id: ++lastCallId,
      overlapped: false,
      streaming: false,
      settled: false,
      bufferedChunks: [],
    };
    liveCalls.add(call);
    if (liveCalls.size > 1) {
      for (const other of liveCalls) {
        other.overlapped = true;
        other.streaming = false;
        if (other.promoteTimer !== undefined) {
          clearTimeout(other.promoteTimer);
          other.promoteTimer = undefined;
        }
      }
    }
    return call;
  }

  function promoteToStreaming(call: LiveCall): void {
    call.promoteTimer = undefined;
    if (call.settled || call.overlapped || !liveCalls.has(call) || liveCalls.size !== 1) return;
    call.streaming = true;
    const chunks = call.bufferedChunks.splice(0);
    for (const chunk of chunks) emit(chunk);
  }

  function pushChunk(call: LiveCall, event: CommandOutputEvent): void {
    if (call.streaming && !call.overlapped && liveCalls.size === 1) {
      emit(event);
      return;
    }
    call.bufferedChunks.push(event);
    if (
      !call.overlapped
      && !call.streaming
      && liveCalls.size === 1
      && call.promoteTimer === undefined
    ) {
      call.promoteTimer = setTimeout(() => promoteToStreaming(call), SOLE_CALL_STREAM_DELAY_MS);
    }
  }

  function finishCall(call: LiveCall): void {
    if (call.settled) return;
    call.settled = true;
    if (call.promoteTimer !== undefined) {
      clearTimeout(call.promoteTimer);
      call.promoteTimer = undefined;
    }
    liveCalls.delete(call);
    const chunks = call.bufferedChunks.splice(0);
    for (const chunk of chunks) emit(chunk);
  }

  return { beginCall, pushChunk, finishCall };
}
