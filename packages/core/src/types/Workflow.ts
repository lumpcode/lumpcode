import type { Agent } from './Agent';
import type { Context } from './Context';
import type { Git } from './Git';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { Shell } from './Shell';
import type { ProjectRoot, WorkspacePath } from './Tagged';

export interface WorkflowInput<
  V extends LumpVariables = LumpVariables,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
  P = void,
> {
  context: Context<CV>;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  /** Value returned by `prepare` for this batch (`undefined` when no `prepare` is set). */
  prepareResult: P;
  /** Read-only. For the author's own async work. Never passed to agent or shell. */
  signal: AbortSignal;
  /** `AO` types the default command's options. */
  agent: Agent<AO>;
  shell: Shell;
  /** Locked `fetch` / `commit` / `push` (pushing the run's own work branch is refused). */
  git: Git<never>;
  /** Written to the run log and emitted as a `log` event. */
  log: (message: string) => void;
}

export interface WorkflowResult<RV extends JsonObject = JsonObject> {
  /** Default true. */
  succeeded?: boolean;
  /** Default true. false: no commit, no push, context stays toDo. */
  push?: boolean;
  message?: string;
  /** Commit subject (or subject + body) for Lumpcode's context commit. Marker trailer is appended automatically. */
  commitMessage?: string;
  /** The context's trace: stored on its workflow history entry and in `contextResults`. */
  variables?: RV;
}

export type WorkflowFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
  P = void,
> = (input: WorkflowInput<V, CV, AO, P>) => Promise<WorkflowResult<RV> | void>;
