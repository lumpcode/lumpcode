import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { SessionId } from './SessionId';
import type { ProjectRoot } from './Tagged';
import type { WorkflowResult } from './Workflow';

export type HistoryEntry<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
> = {
  commandResult: string;
  commandSucceeded: boolean;
  context: Context;
  prompt: string;
  lumpVariables: V;
  variables?: RV;
  projectRoot: ProjectRoot;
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
