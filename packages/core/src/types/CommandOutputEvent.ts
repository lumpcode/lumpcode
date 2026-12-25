import type { ContextResult } from './ContextResult';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { SessionId } from './SessionId';

export type CommandOutputEvent =
  | {
    kind: 'start';
    /** Same on a call's `start`, `chunk`s and `end`: parallel calls' events interleave. */
    callId?: number;
    contextName: string;
    executable: string;
    commandName?: string;
    lumpVariables?: LumpVariables;
    /** Prompt calls: the resolved settings, each only when set. */
    model?: string;
    extraArgs?: string[];
    options?: JsonObject;
    callKind?: 'prompt' | 'shell';
    label?: string;
    sessionId?: SessionId;
  }
  | {
    kind: 'chunk';
    callId?: number;
    contextName: string;
    stream: 'stdout' | 'stderr';
    chunk: string;
  }
  | {
    kind: 'end';
    callId?: number;
    contextName: string;
    succeeded: boolean;
    exitCode?: number | null;
    timedOut?: boolean;
  }
  | {
    kind: 'log';
    contextName: string;
    message: string;
  }
  | {
    kind: 'workflowEnd';
    contextName: string;
    result: ContextResult['result'];
  };
