import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { getGitCommitMessage } from '@lumpcode/cli-utils';
import type { FinishBranch, FollowupContext, JsonObject, WorkspacePath } from '@lumpcode/core';

import { openGithubPrOnce } from './github';

export const OPEN_PR_PROVIDERS = ['github'] as const;
export type OpenPrProvider = (typeof OPEN_PR_PROVIDERS)[number];

const LUMP_BRANCH_PREFIX = 'lump/';
const DEFAULT_RETRIES = 4;
const DEFAULT_RETRY_DELAY_MS = 1_000;

export type OpenPrBranch = FinishBranch;

export type OpenPrResult =
  | { succeeded: true; id: string; url: string; created: boolean }
  | { succeeded: false; error: string };

export type OpenPrContext<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> = Pick<FollowupContext<CV, RV, never>, 'context' | 'result' | 'pushed'>;

type OpenPrTextInput<CV extends JsonObject, RV extends JsonObject> = {
  branch: OpenPrBranch;
  contexts: ReadonlyArray<OpenPrContext<CV, RV>>;
};

export type OpenPrInput<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> = {
  provider: OpenPrProvider;
  branch: OpenPrBranch;
  contexts: ReadonlyArray<OpenPrContext<CV, RV>>;
  workspacePath: WorkspacePath;
  /** Overrides the lump name parsed from `<branchPrefix><lumpName>/...` branches. */
  lumpName?: string;
  /** Overrides `project.json` `branchPrefix` when parsing `lumpName` from `branch.name`. Default: `project.json` in `workspacePath`, else `'lump/'`. */
  branchPrefix?: string;
  title?: (input: OpenPrTextInput<CV, RV>) => string;
  body?: (input: OpenPrTextInput<CV, RV>) => string;
  /** Draft when any pushed context has `result.succeeded === false`. Default `true`. */
  draftOnFailure?: boolean;
  /** Retries after the first attempt on provider failure. Default `4` (5 attempts total). */
  retries?: number;
  /** Initial backoff delay in ms (doubles each retry). Default `1000`. */
  retryDelayMs?: number;
  /** Aborts retries early (e.g. pass `finish`'s `signal`). */
  signal?: AbortSignal;
};

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Opens a PR for `branch` into its base, or returns the open one. Retries transient provider
 * failures (`retries` times, default 4) with exponential backoff and never throws: returns
 * `{ succeeded: true, id, url, created }` or `{ succeeded: false, error }`.
 */
export async function openPr<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
>(input: OpenPrInput<CV, RV>): Promise<OpenPrResult> {
  const {
    provider,
    branch,
    contexts,
    workspacePath,
    title,
    body,
    draftOnFailure = true,
    retries = DEFAULT_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    signal,
  } = input;
  const pushedNames = contexts.filter((c) => c.pushed).map((c) => c.context.name).filter((name) => name.length > 0);
  const label = pushedNames.length > 0 ? pushedNames.join(', ') : branch.name;
  const lumpName = input.lumpName ?? lumpNameFromBranch(
    branch.name,
    input.branchPrefix ?? await readProjectBranchPrefix(workspacePath),
  );
  const textInput = { branch, contexts };
  const resolvedTitle = title?.(textInput) ?? (lumpName ? getGitCommitMessage({ lumpName, contextName: label }) : `LUMP: ${label}`);
  const resolvedBody = body?.(textInput) ?? defaultBody({ label, contexts });
  const draft = draftOnFailure && contexts.some((c) => c.pushed && c.result.succeeded === false);

  const attemptOnce = async (): Promise<{ id: string; url: string; created: boolean }> => {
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
  };

  const maxRetries = Math.max(0, Math.floor(retries));
  let lastError = 'Unknown error';
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) {
      return { succeeded: false, error: 'openPr aborted' };
    }
    try {
      const pr = await attemptOnce();
      return { succeeded: true, ...pr };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attempt < maxRetries) {
      const waited = await sleepWithSignal(retryDelayMs * 2 ** attempt, signal);
      if (!waited) {
        return { succeeded: false, error: lastError };
      }
    }
  }
  return { succeeded: false, error: lastError };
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

async function readProjectBranchPrefix(workspacePath: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(workspacePath, '.lumpcode', 'project.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && 'branchPrefix' in parsed) {
      const value = (parsed as { branchPrefix?: unknown }).branchPrefix;
      if (typeof value === 'string' && value.length > 1 && value.endsWith('/')) {
        return value;
      }
    }
  } catch {
    // Missing or unreadable project.json falls back to the default prefix.
  }
  return LUMP_BRANCH_PREFIX;
}

function lumpNameFromBranch(branchName: string, branchPrefix: string): string | undefined {
  if (!branchName.startsWith(branchPrefix)) return undefined;
  const rest = branchName.slice(branchPrefix.length);
  const slash = rest.indexOf('/');
  return slash > 0 ? rest.slice(0, slash) : undefined;
}
