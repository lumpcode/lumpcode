import type { SessionId } from './SessionId';
import { Context } from './Context';
import type { JsonObject } from './Json';
import { ContextRunState } from './ContextRunState';
import { LumpVariables } from './LumpVariables';
import { WorkflowResult } from './Workflow';

export type HistoryEntry<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
> = {
    commandResult: string;
    commandSucceeded: boolean;
    context: Context;
    prompt: string;
    contextRunState: ContextRunState;
    lumpVariables: V;
    variables?: RV;
    projectRoot: string;
    kind: 'prompt' | 'shell' | 'workflow';
    label?: string;
    command?: string;
    sessionId?: SessionId;
    /** Prompt entries: the resolved model, extraArgs, options of the call, each only when set. */
    model?: string;
    extraArgs?: string[];
    options?: JsonObject;
    workflowResult?: WorkflowResult<RV>;
};
