# Requirements: Kit `openPr` and `listenPrComments` (`open-pr-once`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **32** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-api` |
| **Packages** | `@lumpcode/recipes` (primary: `src/kit/openPr/`, `src/kit/listenPrComments/`, `src/kit/index.ts`), `lumpcode` (`cli-meta`, re-exports recipes automatically). `@lumpcode/core`, `@lumpcode/cli`, `.lumpcode/templates/main.ts` stay unchanged here (`openPrPostTeardown` removal and `.lumpcode/templates/main.ts` switch happen in top-level `remove-post-teardown-hook` after a nightly ships these helpers) |

Implements umbrella decision 17 (recipe kit helpers) from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

Opening a PR and listening for PR review comments belong in `@lumpcode/recipes` so the CLI remains unlinked to any git host. Today `@lumpcode/recipes` only ships `openPrPostTeardown` (which returns `void`, swallows failures, and runs in the old teardown hook) and has no PR comment listener. Followups need an idempotent `openPr` that returns a provider-neutral JSON object `{ id, url, created }` suitable for `once()`, and a `listenPrComments` helper that feeds review comments with `commitSha` into `contexts.ofCommit`, deduplicates across host restarts via `state`, and stops automatically once `branch.isClosed()`.

## Goals

1. Export idempotent `openPr` from `@lumpcode/recipes` kit (and `lumpcode`), returning provider-neutral `{ id: string; url: string; created: boolean }` and throwing on provider errors so `once()` retries.
2. Export `listenPrComments` from `@lumpcode/recipes` kit (and `lumpcode`), polling GitHub PR review comments with `commitSha`, persisting handled comment ids in `state`, and stopping when `branch.isClosed()` or `onClose` fires.
3. Keep `openPrPostTeardown` untouched in this ticket so `.lumpcode/templates/main.ts` and `repoLumps.unit.test.ts` remain green until a nightly publishes these helpers and top-level `remove-post-teardown-hook` switches the template and deletes `openPrPostTeardown`.

## Non-goals

- Supporting GitLab, Bitbucket, or Azure DevOps providers in this ticket (keep `provider: OpenPrProvider` extensible and `id: string` provider-neutral; implement `'github'` via `gh` now).
- Modifying `.lumpcode/templates/main.ts` or removing `openPrPostTeardown` / `postTeardownWorkspaceFn` (handled in top-level `remove-post-teardown-hook` after nightly pin).
- Adding any git-host logic to `@lumpcode/cli` or `@lumpcode/core`.

## User stories / use cases

- As a lump author, I call `const pr = await once(() => openPr({ provider: 'github', branch, contexts, workspacePath }), 'open-pr')` inside `followup`; if the host crashes after creating the PR but before `once` persists, the relaunch finds the existing open PR and returns `{ id, url, created: false }` without creating a duplicate.
- As a lump author, I call `listenPrComments({ provider: 'github', prId: pr.id, branch, workspacePath, state, onClose }, handler)` and receive each new inline review comment once (surviving host restarts), with `comment.commitSha` ready for `contexts.ofCommit(comment.commitSha)`.

## Proposed behavior and UX

### `openPr` (`packages/recipes/src/kit/openPr/main.ts`)

```ts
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

export type OpenPrInput<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
> = {
  provider: OpenPrProvider;
  branch: FollowupBranch;
  /** Omits `agent` so `FollowupContexts<CV, RV, AO>` with any preset options `AO` is assignable without contravariance errors. */
  contexts: ReadonlyArray<OpenPrContext<CV, RV>>;
  workspacePath: WorkspacePath;
  /** Overrides the lump name parsed from `lump/<lumpName>/...` branches. */
  lumpName?: string;
  title?: (input: { branch: FollowupBranch; contexts: ReadonlyArray<OpenPrContext<CV, RV>> }) => string;
  body?: (input: { branch: FollowupBranch; contexts: ReadonlyArray<OpenPrContext<CV, RV>> }) => string;
  /** Draft when any pushed context has `result.succeeded === false`. Default `true`. */
  draftOnFailure?: boolean;
};

export async function openPr<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
>(input: OpenPrInput<CV, RV>): Promise<OpenPrResult>;
```

- **Title, body, and draft defaults** (matching existing `openPrPostTeardown` behavior):
  - Pushed context names = `contexts.filter((c) => c.pushed).map((c) => c.context.name)`. Label = pushed names joined by `', '` (fallback `branch.name`).
  - Default title: `getGitCommitMessage({ lumpName, contextName: label })` when `lumpName` is provided or parsed from `lump/<lumpName>/...`, else `LUMP: <label>`.
  - Default body: `### <context.name>\n<result.message>` for contexts with a non-empty message, plus a `### Not pushed (still toDo)` bullet list for contexts with `pushed === false`; fallback `LUMP contexts: <label>`.
  - `draft = draftOnFailure && contexts.some((c) => c.pushed && c.result.succeeded === false)`.
- **GitHub provider (`provider: 'github'`, via `execBinary` with `gh`, `cwd: workspacePath`)**:
  1. Check existing open PR: `gh pr list --head <branch.name> --base <branch.baseBranch> --state open --json number,url`. If the returned array is non-empty, return `{ id: String(first.number), url: first.url, created: false }`.
  2. Create PR: `gh pr create [--draft] --base <branch.baseBranch> --head <branch.name> --title <title> --body <body>`. Resolve `{ id, url }` from the created PR (parse returned URL / query `gh pr view <branch.name> --json number,url` if needed) and return `{ id: String(number), url, created: true }`.
  3. On any `gh` failure (non-zero exit or invalid JSON), **throw** an `Error` containing the `gh` stderr/message so `once()` stores nothing and retries on relaunch.
- Return value is plain JSON (`OpenPrResult` is assignable to `JsonObject` / `JsonValue`), so it works directly inside `once(() => openPr(...), 'open-pr')`.

### `listenPrComments` (`packages/recipes/src/kit/listenPrComments/main.ts`)

```ts
export type PrReviewComment = {
  id: string;
  body: string;
  commitSha: string;
  path?: string;
  line?: number;
  author: string;
  createdAt: string;
  url: string;
};

export type ListenPrCommentsInput = {
  provider: OpenPrProvider;
  /** Provider-neutral PR/MR id returned by `openPr` (`pr.id`). */
  prId: string;
  branch: FollowupBranch;
  workspacePath: WorkspacePath;
  /** Persists handled comment ids across host restarts. */
  state: FollowupState;
  /** Key in `state`. Default `'listen-pr-comments'`. */
  stateKey?: string;
  /** Poll interval in milliseconds. Default `60_000`. */
  pollIntervalMs?: number;
  /** Stops the polling timer automatically on followup close. */
  onClose?: FollowupInput['onClose'];
  /** Optional sink for transient poll or handler errors. */
  log?: (message: string) => void;
};

export type PrCommentsListener = {
  stop(): void;
};

export function listenPrComments(
  input: ListenPrCommentsInput,
  handler: (comment: PrReviewComment) => MaybePromise<void>,
): PrCommentsListener;
```

- **Polling loop**:
  - Runs non-overlapping poll cycles: starts the first poll on the next tick, then schedules the next poll `pollIntervalMs` (default `60_000`) after the current cycle finishes.
  - Before each poll and before invoking `handler` for each comment, checks `stopped || await branch.isClosed()`. When closed, calls `stop()` and exits immediately without invoking `handler`.
  - When `onClose` is provided, registers `onClose(() => stop())`.
  - `stop()` clears any pending timer and prevents any further handler invocations.
- **GitHub provider (`provider: 'github'`, via `execBinary` with `gh`, `cwd: workspacePath`)**:
  - Fetches review comments via `gh api --paginate repos/{owner}/{repo}/pulls/<prId>/comments` (slurping paginated JSON arrays when `--paginate` emits multiple pages).
  - Maps each entry with a non-empty `commit_id || original_commit_id` to `PrReviewComment` (`id: String(c.id)`, `body: c.body`, `commitSha: c.commit_id || c.original_commit_id`, optional `path`, optional `line: c.line ?? c.original_line`, `author: c.user?.login ?? ''`, `createdAt: c.created_at`, `url: c.html_url`). Entries without a commit sha are skipped.
- **Deduplication and error handling**:
  - Loads handled comment ids from `await state.get<string[]>(stateKey)` (default `[]`).
  - Processes unhandled comments in chronological order (`createdAt` ascending, tie-break `id`).
  - Records `comment.id` into `state.set(stateKey, [...handled, comment.id])` **after** `await handler(comment)` resolves normally.
  - If `handler(comment)` throws, logs the error via `log` (if provided) and does **not** record `comment.id` so the comment can retry on a later poll or host restart.
  - If a `gh` poll fails (network/rate limit), logs via `log` and waits for the next poll without crashing the host.

## Technical approach

1. **`packages/recipes/src/kit/openPr/main.ts`** and **`github.ts`** (new): implement `openPr` and GitHub `gh` adapter (can share pure title/body helpers with `openPrPostTeardown` internally or keep clean standalone helpers so `openPrPostTeardown` deletes cleanly later).
2. **`packages/recipes/src/kit/listenPrComments/main.ts`** and **`github.ts`** (new): implement `listenPrComments` and GitHub `gh api` adapter with paginated JSON parsing and `state`-backed deduplication.
3. **`packages/recipes/src/kit/index.ts`**: export `openPr`, `OpenPrContext`, `OpenPrInput`, `OpenPrResult`, `listenPrComments`, `ListenPrCommentsInput`, `PrReviewComment`, `PrCommentsListener`.

## Testing strategy

- **Type test (`packages/recipes`)**:
  - Verify calling `openPr({ provider: 'github', branch, contexts, workspacePath })` inside a `defineConfig` lump with `agent: { command: 'claude-code' }` compiles cleanly (no contravariance error on `FollowupContexts<CV, RV, ClaudeCodePresetOptions>`).

- **Unit/Integration with a fake `gh` shim on `PATH` in `os.tmpdir()` (`packages/recipes`)**:
  - `openPr`:
    - When `gh pr list` returns an existing open PR, does not call `gh pr create` and returns `{ id, url, created: false }`.
    - When `gh pr list` returns `[]`, calls `gh pr create` with expected `--base`, `--head`, `--title`, `--body`, and `--draft` (only when a pushed context has `succeeded: false` and `draftOnFailure !== false`), returning `{ id, url, created: true }`.
    - When `gh` exits non-zero, rejects with an `Error` (so `once()` does not cache failure).
    - Default body omits `notPushed` failure from draft check and lists `Not pushed (still toDo)`.
  - `listenPrComments`:
    - Delivers new comments in chronological order with `commitSha`, `path`, `line`, `author`, `url`, and persists handled ids in `state`.
    - Restarting `listenPrComments` with the same `state` skips previously handled comments.
    - When `handler` throws on a comment, its id is not recorded and the next poll retries it.
    - Stops polling and skips remaining comments as soon as `branch.isClosed()` becomes `true` (and when `onClose` or `stop()` fires).
    - Survives a transient `gh api` failure and processes comments on the next poll.
    - Handles multi-page `--paginate` JSON output from `gh api`.
  - **E2E (`packages/apps/cli` or `packages/recipes` integration)**:
    - Full loop with a fake `gh` binary: followup opens PR via `once(() => openPr(...))`, `listenPrComments` delivers a review comment pointing at a context's commit sha, `contexts.ofCommit(comment.commitSha)` resolves the context, and `git.commit({ message, context: target })` + `git.push()` pushes a commit ending in `- LUMP followup: <lump> - <context>`.

## Acceptance criteria

- `openPr` is exported from `@lumpcode/recipes` and `lumpcode`, is idempotent for `(head, base)`, returns provider-neutral `{ id: string; url: string; created: boolean }`, and throws on provider failure.
- `listenPrComments` is exported from `@lumpcode/recipes` and `lumpcode`, delivers `PrReviewComment` with `commitSha`, deduplicates handled comments across restarts via `state`, retries comments whose handler threw, and stops when `branch.isClosed()`, `onClose`, or `stop()` triggers.
- Neither `@lumpcode/cli` nor `@lumpcode/core` imports or calls `gh` or any git-host API.
- `openPrPostTeardown` and `.lumpcode/templates/main.ts` remain working and all existing repo-lump tests stay green.
