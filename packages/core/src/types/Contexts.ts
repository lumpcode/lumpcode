import type { CodeBasePath } from './CodeBasePath';
import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { BranchName, ProjectRoot } from './Tagged';

/** What asked for the work: a group's cron or `lumpcode run`. */
export type LumpTrigger = 'cron' | 'run';

/** What a `contexts` function receives. */
export interface ContextsInput<LV extends LumpVariables = LumpVariables> {
  /** The tree the contexts are sourced from. */
  projectRoot: ProjectRoot;
  /** The concrete discovery branch the contexts are sourced for. */
  discoveryBranch: BranchName;
  lumpVariables: LV;
  /** What asked for the work: a group's cron or `lumpcode run`. */
  trigger: LumpTrigger;
  /**
     * The tree's files and directories, from git (tracked plus untracked, ignored files left
     * out). The repo is walked on the first call only; later calls share that result.
     */
  files: () => Promise<CodeBasePath[]>;
}

/** The function form of `contexts`; what kit helpers (`matchFiles`, `fromPathTemplate`) return. */
export type ContextsFn<
  CV extends JsonObject = JsonObject,
  LV extends LumpVariables = LumpVariables,
> = (input: ContextsInput<LV>) => MaybePromise<Context<CV>[]>;

/** A lump's contexts: a literal list, or a function of `ContextsInput`. */
export type Contexts<
  CV extends JsonObject = JsonObject,
  LV extends LumpVariables = LumpVariables,
> = Context<CV>[] | ContextsFn<CV, LV>;
