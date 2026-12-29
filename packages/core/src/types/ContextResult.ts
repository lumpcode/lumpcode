import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { WorkflowResult } from './Workflow';

export type ContextResultOutcome = 'pushed' | 'notPushed' | 'failed' | 'aborted';

export interface ContextResult<RV extends JsonObject = JsonObject> {
  context: Context;
  outcome: ContextResultOutcome;
  /** Normalized: void → succeeded and push true; throw → succeeded and push false, with message. */
  result: Required<Pick<WorkflowResult<RV>, 'succeeded' | 'push'>> & Pick<WorkflowResult<RV>, 'message' | 'commitMessage' | 'variables'>;
}
