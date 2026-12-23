import type { Context } from './Context';
import type { ContextResult } from './ContextResult';
import type { JsonObject, JsonValue } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { Shell } from './Shell';
import type { BranchName, ProjectRoot, WorkspacePath } from './Tagged';

export interface FinishBranch {
  readonly name: BranchName;
  readonly baseBranch: BranchName;
}

export interface FinishContext<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> {
  context: Context<CV>;
  /** The workflow's normalized result. */
  result: ContextResult<RV>['result'];
  /** true when this context committed and the branch push succeeded. */
  pushed: boolean;
}

export interface FinishInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
> {
  /** The pushed branch; undefined when nothing was pushed, push failed, or in shared mode. */
  branch: FinishBranch | undefined;
  /** Every context that ran, in run order. */
  contexts: readonly FinishContext<CV, RV>[];
  /** Value returned by `prepare` for this batch (`undefined` when no `prepare` is set). */
  prepareResult: P;
  /** true when any context threw, was aborted, or git commit/discard/push failed. */
  failed: boolean;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  shell: Shell;
  log: (message: string) => void;
  /** Bound to finish's own timeout (default 5 min), independent of run abort so teardown can finish. */
  signal: AbortSignal;
}

export type FinishFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  P = void,
  FR extends JsonValue = JsonValue,
> = (input: FinishInput<V, RV, CV, P>) => MaybePromise<FR | undefined | void>;
