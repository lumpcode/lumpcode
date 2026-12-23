# Requirements: Kit `openPr` and `listenPrComments` (`open-pr-once`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **32** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-api` |
| **Packages** | `@lumpcode/recipes` (primary: `src/kit/openPr/`, `src/kit/listenPrComments/`, `src/kit/index.ts`), `lumpcode` (`cli-meta`, re-exports recipes automatically). `@lumpcode/core`, `@lumpcode/cli`, `.lumpcode/templates/main.ts` stay unchanged (`openPrPostTeardown` removal and template switch live in top-level `remove-post-teardown-hook` after a nightly ships these helpers) |

Implements umbrella decision 17 (recipe kit helpers) from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

Opening a PR and polling PR review comments belong in `@lumpcode/recipes` so the CLI stays unlinked to any git host. Today `@lumpcode/recipes` only ships `openPrPostTeardown` (returns `void`, swallows failures, tied to the deprecated teardown hook) and has no PR comment listener. Followups need an idempotent `openPr` returning a provider-neutral JSON object `{ id, url, created }` for `once()`, and a `listenPrComments` helper feeding review comments with `commitSha` into `contexts.ofCommit`, deduplicating across host restarts via `state`, and stopping on `branch.isClosed()`.

## Goals

1. Export idempotent `openPr` from `@lumpcode/recipes` kit (and `lumpcode`), returning provider-neutral `{ id: string; url: string; created: boolean }` and throwing on provider errors so `once()` retries.
2. Export `listenPrComments` from `@lumpcode/recipes` kit (and `lumpcode`), polling GitHub PR review comments with `commitSha`, deduplicating handled comment ids in `state`, and stopping on `branch.isClosed()` / `onClose`.
3. Keep `openPrPostTeardown` intact so `.lumpcode/templates/main.ts` and `repoLumps.unit.test.ts` stay green until top-level `remove-post-teardown-hook` runs after nightly pin.

## Non-goals

- Supporting GitLab, Bitbucket, or Azure DevOps providers in this ticket (keep `provider: OpenPrProvider` extensible and `id: string` provider-neutral; implement `'github'` via `gh` now).
- Modifying `.lumpcode/templates/main.ts` or removing `openPrPostTeardown` / `postTeardownWorkspaceFn` (handled in `remove-post-teardown-hook`).
- Adding any git-host logic to `@lumpcode/cli` or `@lumpcode/core`.

## Proposed behavior and UX

### `openPr` (`packages/recipes/src/kit/openPr/main.ts`)

Provides an idempotent, provider-neutral PR opener safe to wrap in `once()` across host crashes. `OpenPrContext` omits `agent` so `FollowupContexts<CV, RV, AO>` with any preset options `AO` is assignable without contravariance compile errors.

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

- **Defaults** (matching `openPrPostTeardown`):
  - Label: pushed context names joined by `', '` (fallback `branch.name`).
  - Title: `getGitCommitMessage({ lumpName, contextName: label })` when `lumpName` is passed or parsed from `lump/<lumpName>/...`, else `LUMP: <label>`.
  - Body: `### <context.name>\n<result.message>` for contexts with a non-empty message, plus `### Not pushed (still toDo)` bullets for `pushed === false`; fallback `LUMP contexts: <label>`.
  - `draft = draftOnFailure && contexts.some((c) => c.pushed && c.result.succeeded === false)`.
- **GitHub (`provider: 'github'`, via `execBinary` with `gh`, `cwd: workspacePath`)**:
  1. Check existing open PR: `gh pr list --head <branch.name> --base <branch.baseBranch> --state open --json number,url`; if non-empty, return `{ id: String(first.number), url: first.url, created: false }`.
  2. Else create via `gh pr create [--draft] --base <base> --head <head> --title <title> --body <body>`, resolve `{ id: String(number), url }` (parsing output URL or querying `gh pr view <branch.name> --json number,url`), and return `{ id, url, created: true }`.
  3. On any `gh` non-zero exit or invalid JSON, **throw** `Error` with stderr so `once()` stores nothing and retries on relaunch.

Crash-recovery trace:
- Followup calls `once(() => openPr(...), 'open-pr')`, `gh pr create` succeeds, then host gets `SIGKILL` before `once` persists
- Then supervisor relaunches host and `once()` runs `openPr(...)` again
- So `gh pr list` finds the open PR and returns `{ id, url, created: false }` without creating a duplicate

### `listenPrComments` (`packages/recipes/src/kit/listenPrComments/main.ts`)

Polls PR review comments without overlapping cycles, deduplicates handled comments across host restarts via `state`, and stops automatically when the branch closes.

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

- **Loop & stop**: first poll runs on next tick; next poll schedules `pollIntervalMs` (default `60_000`) after the prior cycle finishes (non-overlapping). Checks `stopped || await branch.isClosed()` before each poll and before each comment callback; if closed, calls `stop()` and returns. Registers `onClose(() => stop())` when `onClose` is passed.
- **GitHub (`provider: 'github'`, via `execBinary` with `gh`, `cwd: workspacePath`)**: runs `gh api --paginate repos/{owner}/{repo}/pulls/<prId>/comments` (slurping multi-page JSON arrays), maps entries with non-empty `commit_id || original_commit_id` to `PrReviewComment` (`id: String(c.id)`, `commitSha`, optional `path`, optional `line: c.line ?? c.original_line`, `author`, `createdAt`, `url`), skipping entries without a commit sha.
- **Deduplication & error handling**: reads handled id list from `state.get<string[]>(stateKey)` (default `[]`), processes unhandled comments chronologically (`createdAt`, then `id`), and persists `comment.id` via `state.set(stateKey, ...)` **after** `handler(comment)` resolves. If `handler` throws, logs via `log` and leaves `comment.id` unrecorded so it retries. Transient `gh` poll errors log via `log` and retry on the next poll.

## Technical approach

1. **`packages/recipes/src/kit/openPr/main.ts`** and **`github.ts`** (new): implement `openPr` and GitHub adapter (standalone helpers so `openPrPostTeardown` can be deleted cleanly later).
2. **`packages/recipes/src/kit/listenPrComments/main.ts`** and **`github.ts`** (new): implement `listenPrComments` and paginated GitHub adapter with `state` deduplication.
3. **`packages/recipes/src/kit/index.ts`**: export `openPr`, `OpenPrContext`, `OpenPrInput`, `OpenPrResult`, `listenPrComments`, `ListenPrCommentsInput`, `PrReviewComment`, `PrCommentsListener`.

## Testing strategy

- **Type test (`packages/recipes`)**: calling `openPr({ provider: 'github', branch, contexts, workspacePath })` inside a `defineConfig` lump with `agent: { command: 'claude-code' }` compiles cleanly (no `AO` contravariance error).
- **Unit/Integration with a fake `gh` shim on `PATH` in `os.tmpdir()` (`packages/recipes`)**:
  - `openPr`: existing open PR returns `{ id, url, created: false }` without calling `gh pr create`; missing PR creates with expected flags (`--draft` only on pushed `succeeded: false` when `draftOnFailure !== false`) and returns `{ id, url, created: true }`; non-zero `gh` throws; `notPushed` contexts list under `Not pushed (still toDo)` and do not trigger `--draft`.
  - `listenPrComments`: chronological delivery with `commitSha`; restart with same `state` skips handled ids; throwing handler leaves id unrecorded for retry; stops on `branch.isClosed()`, `onClose`, or `stop()`; survives transient `gh api` failure; parses multi-page `--paginate` output.
- **E2E (`packages/apps/cli` or `packages/recipes`)**: fake `gh` full loop: `once(() => openPr(...))` -> `listenPrComments` delivers review comment -> `contexts.ofCommit(comment.commitSha)` resolves target -> `git.commit({ message, context: target })` + `git.push()` pushes commit ending in `- LUMP followup: <lump> - <context>`.

## Acceptance criteria

- `openPr` and `listenPrComments` are exported from `@lumpcode/recipes` and `lumpcode` with provider-neutral `id` / `prId` and compile cleanly in `claude-code` preset lumps.
- `openPr` is idempotent for `(head, base)` and throws on provider failure; `listenPrComments` deduplicates across restarts via `state`, retries failed handlers, and stops on closure.
- Neither `@lumpcode/cli` nor `@lumpcode/core` imports or invokes `gh` or any git-host API.
- `openPrPostTeardown`, `.lumpcode/templates/main.ts`, and existing repo-lump tests stay untouched and green.
