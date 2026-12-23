import type { FollowupBranch, FollowupContext, JsonObject, WorkspacePath } from '@lumpcode/core';

import type { OpenPrProvider } from '../openPrPostTeardown';

export type OpenPrResult = {
  /** Provider-neutral PR/MR identifier (stringified PR number on GitHub, e.g. `"123"`). */
  id: string;
  url: string;
  /** true when created by this call; false when an open PR for (head, base) already existed. */
  created: boolean;
};

export type OpenPrContext<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> = Pick<FollowupContext<CV, RV, never>, 'context' | 'result' | 'pushed'>;

type OpenPrTextInput<CV extends JsonObject, RV extends JsonObject> = {
  branch: FollowupBranch;
  contexts: ReadonlyArray<OpenPrContext<CV, RV>>;
};

export type OpenPrInput<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> = {
  provider: OpenPrProvider;
  branch: FollowupBranch;
  contexts: ReadonlyArray<OpenPrContext<CV, RV>>;
  workspacePath: WorkspacePath;
  /** Overrides the lump name parsed from `lump/<lumpName>/...` branches. */
  lumpName?: string;
  title?: (input: OpenPrTextInput<CV, RV>) => string;
  body?: (input: OpenPrTextInput<CV, RV>) => string;
  /** Draft when any pushed context has `result.succeeded === false`. Default `true`. */
  draftOnFailure?: boolean;
};

/** Opens a PR for `branch` into its base, or returns the open one. open-pr-once: implemented in the impl stage. */
export async function openPr<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
>(_input: OpenPrInput<CV, RV>): Promise<OpenPrResult> {
  throw new Error('openPr: not implemented');
}
