import { getGitCommitMessage } from '@lumpcode/cli-utils';
import type { FollowupBranch, FollowupContext, JsonObject, WorkspacePath } from '@lumpcode/core';

import type { OpenPrProvider } from '../openPrPostTeardown';
import { openGithubPrOnce } from './github';

const LUMP_BRANCH_PREFIX = 'lump/';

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

/**
 * Opens a PR for `branch` into its base, or returns the open one, so it is resumable inside `once()`.
 * Throws on any provider failure so `once()` stores nothing and retries.
 */
export async function openPr<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
>(input: OpenPrInput<CV, RV>): Promise<OpenPrResult> {
  const { provider, branch, contexts, workspacePath, title, body, draftOnFailure = true } = input;
  const pushedNames = contexts.filter((c) => c.pushed).map((c) => c.context.name).filter((name) => name.length > 0);
  const label = pushedNames.length > 0 ? pushedNames.join(', ') : branch.name;
  const lumpName = input.lumpName ?? lumpNameFromBranch(branch.name);
  const textInput = { branch, contexts };
  const resolvedTitle = title?.(textInput) ?? (lumpName ? getGitCommitMessage({ lumpName, contextName: label }) : `LUMP: ${label}`);
  const resolvedBody = body?.(textInput) ?? defaultBody({ label, contexts });
  const draft = draftOnFailure && contexts.some((c) => c.pushed && c.result.succeeded === false);

  switch (provider) {
    case 'github':
      return openGithubPrOnce({
        cwd: workspacePath,
        head: branch.name,
        base: branch.baseBranch,
        title: resolvedTitle,
        body: resolvedBody,
        draft,
      });
    default: {
      const _exhaustive: never = provider;
      throw new Error(`Unhandled PR provider: ${_exhaustive}`);
    }
  }
}

function defaultBody(input: { label: string; contexts: ReadonlyArray<OpenPrContext<JsonObject, JsonObject>> }): string {
  const { label, contexts } = input;
  const sections = contexts.flatMap(({ context, result }) =>
    result.message ? [`### ${context.name}\n${result.message}`] : [],
  );
  const notPushed = contexts.filter((c) => !c.pushed);
  if (notPushed.length > 0) {
    sections.push(['### Not pushed (still toDo)', ...notPushed.map((c) => `- ${c.context.name}`)].join('\n'));
  }
  return sections.length > 0 ? sections.join('\n\n') : `LUMP contexts: ${label}`;
}

function lumpNameFromBranch(branchName: string): string | undefined {
  if (!branchName.startsWith(LUMP_BRANCH_PREFIX)) return undefined;
  const rest = branchName.slice(LUMP_BRANCH_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash > 0 ? rest.slice(0, slash) : undefined;
}
