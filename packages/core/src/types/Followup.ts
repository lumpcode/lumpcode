import type { Agent } from './Agent';
import type { Context } from './Context';
import type { ContextResult } from './ContextResult';
import type { FinishBranch } from './Finish';
import type { Git } from './Git';
import type { JsonObject, JsonValue } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { Shell } from './Shell';
import type { ProjectRoot, WorkspacePath } from './Tagged';

export type FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed';

export interface FollowupBranch extends FinishBranch {
  /** Live check: true once closure is requested or detected. */
  isClosed(): Promise<boolean>;
}

/** Per-followup JSON values, persisted across relaunches; stored apart from `once`. */
export interface FollowupState {
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
  set(key: string, value: JsonValue): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface FollowupContext<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> {
  context: Context<CV>;
  /** The workflow's normalized result. */
  result: ContextResult<RV>['result'];
  /** false: the workflow returned `push: false` (no marker on the branch). */
  pushed: boolean;
  /** Bound to this context; sessions resume by name. */
  agent: Agent<AO>;
}

export interface FollowupContexts<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> extends ReadonlyArray<FollowupContext<CV, RV, AO>> {
  /** The context a commit belongs to (`LUMP:` marker first, then the `LUMP-Followup:` trailer or legacy `LUMP followup:` line); undefined otherwise. */
  ofCommit(sha: string): Promise<FollowupContext<CV, RV, AO> | undefined>;
}

export interface FollowupInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
  FR extends JsonValue = JsonValue,
> {
  /** The pushed branch; undefined when the run pushed nothing. */
  branch: FollowupBranch | undefined;
  contexts: FollowupContexts<CV, RV, AO>;
  /** JSON value returned by `finish`; undefined when `finish` is omitted, returned void, or failed. */
  finishResult: FR | undefined;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  /** The run's workspace, handed over; recreated at the same path if missing. */
  workspacePath: WorkspacePath;
  shell: Shell;
  log: (message: string) => void;
  /** Exclusive and reentrant; refused once the followup is closed. */
  lock<T>(fn: () => Promise<T>): Promise<T>;
  /** `push` defaults to the pushed branch. */
  git: Git<FollowupContext<CV, RV, AO>>;
  once<T extends JsonValue>(fn: () => MaybePromise<T>, key?: string): Promise<T>;
  state: FollowupState;
  /** Marks the followup closed now; resolves without waiting for the cleanup. */
  close(): Promise<void>;
  onClose(handler: (input: { reason: FollowupCloseReason }) => MaybePromise<void>): void;
}

export type FollowupFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
  FR extends JsonValue = JsonValue,
> = (input: FollowupInput<V, RV, CV, AO, FR>) => Promise<void>;
