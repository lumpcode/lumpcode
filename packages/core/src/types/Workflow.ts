import type { Agent } from './Agent';
import type { Context } from './Context';
import type { Git } from './Git';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { Shell } from './Shell';
import type { ProjectRoot, WorkspacePath } from './Tagged';

/**
 * Runs `fn` on the first call with `key` (default `'default'`) in the batch (one branch)
 * and returns its stored value on later calls. A throw stores nothing.
 */
export type Once = <T>(fn: () => MaybePromise<T>, key?: string) => Promise<T>;

export interface WorkflowInput<
  V extends LumpVariables = LumpVariables,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> {
  context: Context<CV>;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  /** Read-only. For the author's own async work. Never passed to agent or shell. */
  signal: AbortSignal;
  /** `AO` types the default command's options. */
  agent: Agent<AO>;
  shell: Shell;
  /** Locked `fetch` / `commit` / `push` (pushing the run's own work branch is refused). */
  git: Git<never>;
  /** Written to the run log and emitted as a `log` event. */
  log: (message: string) => void;
  /** Once per batch (one branch): `once(() => prepare())` at the start of the workflow. */
  once: Once;
}

export interface WorkflowResult<RV extends JsonObject = JsonObject> {
  /** Default true. */
  succeeded?: boolean;
  /** Default true. false: no commit, no push, context stays toDo. */
  push?: boolean;
  message?: string;
  /** The context's trace: stored on its workflow history entry and in `contextResults`. */
  variables?: RV;
}

export type WorkflowFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> = (input: WorkflowInput<V, CV, AO>) => Promise<WorkflowResult<RV> | void>;
