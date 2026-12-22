import type { CodeBasePath, Context, Contexts, Failure, JsonObject, LumpTrigger, LumpVariables, Success } from '../../types';
import { failure, isBranchName, isProjectRoot } from '../../utils';
import { getCodeBasePaths } from '../getCodeBasePaths';
import { validateContexts } from '../validateContexts';

/** `files()` rejects with it when git cannot list the tree. */
export class CodeBasePathsError extends Error {
  constructor(reason: string) {
    super(`Failed to get code base paths: ${reason}`);
    this.name = 'CodeBasePathsError';
  }
}

/**
 * The one sourcing path: builds the `ContextsInput`, takes the list or awaits the function, and
 * returns `validateContexts`' result. `files()` walks `projectRoot` on its first call only and
 * shares that promise; a git failure rejects with `Failed to get code base paths: <reason>`.
 * An author throw propagates.
 */
export async function sourceContexts<
  CV extends JsonObject = JsonObject,
  LV extends LumpVariables = LumpVariables,
>(input: {
  contexts: Contexts<CV, LV> | unknown;
  projectRoot: string;
  discoveryBranch: string;
  lumpVariables: LV;
  trigger: LumpTrigger;
}): Promise<Success<Context<CV>[]> | Failure<string>> {
  const { contexts, projectRoot, discoveryBranch, lumpVariables, trigger } = input;
  if (typeof contexts !== 'function') return validateContexts(contexts) as Success<Context<CV>[]> | Failure<string>;

  let scan: Promise<CodeBasePath[]> | undefined;
  const files = () => {
    scan ??= getCodeBasePaths({ cwd: projectRoot }).then((result) => {
      if (!result.success) throw new CodeBasePathsError(result.data.message);
      return result.data;
    });
    return scan;
  };

  if (!isProjectRoot(projectRoot)) {
    return failure(`Invalid projectRoot: ${JSON.stringify(projectRoot)}`);
  }
  if (!isBranchName(discoveryBranch)) {
    return failure(`Invalid discoveryBranch: ${JSON.stringify(discoveryBranch)}`);
  }

  const raw: unknown = await contexts({
    projectRoot,
    discoveryBranch,
    lumpVariables,
    trigger,
    files,
  });
  return validateContexts(raw) as Success<Context<CV>[]> | Failure<string>;
}
