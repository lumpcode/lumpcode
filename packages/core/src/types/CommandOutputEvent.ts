import type { ContextResult } from './ContextResult';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { SessionId } from './SessionId';

export type CommandOutputEvent =
  | {
    kind: 'start';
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
    contextName: string;
    stream: 'stdout' | 'stderr';
    chunk: string;
  }
  | {
    kind: 'end';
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
