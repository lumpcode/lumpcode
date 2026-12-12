import type { SessionId } from './SessionId';
import { ContextResult } from './ContextResult';
import { LumpVariables } from './LumpVariables';
import type { JsonObject } from './Json';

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
