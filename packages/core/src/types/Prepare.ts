import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { Shell } from './Shell';
import type { ProjectRoot, WorkspacePath } from './Tagged';

export interface PrepareInput<
  V extends LumpVariables = LumpVariables,
  CV extends JsonObject = JsonObject,
> {
  contexts: readonly Context<CV>[];
  lumpVariables: V;
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  shell: Shell;
  log: (message: string) => void;
  /** Bound to the run signal and `timeoutMillis`. */
  signal: AbortSignal;
}

export type PrepareFn<
  V extends LumpVariables = LumpVariables,
  CV extends JsonObject = JsonObject,
  P = void,
> = (input: PrepareInput<V, CV>) => MaybePromise<P>;
