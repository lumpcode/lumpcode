import type { SessionId } from './SessionId';
import { Context } from './Context';
import type { JsonObject } from './Json';
import { ContextRunState } from './ContextRunState';
import { LumpVariables } from './LumpVariables';
import { StepVariables } from './StepVariables';
import { WorkflowResult } from './Workflow';

export type HistoryEntry<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = {
    commandResult: string;
    commandSucceeded: boolean;
    context: Context;
    prompt: string;
    contextRunState: ContextRunState;
    lumpVariables: V;
    stepVariables?: SV;
    projectRoot: string;
    kind: 'prompt' | 'shell' | 'workflow';
    label?: string;
    command?: string;
    sessionId?: SessionId;
    /** Prompt entries: the resolved model, extraArgs, options of the call, each only when set. */
    model?: string;
    extraArgs?: string[];
    options?: JsonObject;
    workflowResult?: WorkflowResult<SV>;
};
