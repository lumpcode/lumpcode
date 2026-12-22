# Requirements: Shared `git` input (`git-input`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **29** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (primary: `Git<C>` type, `WorkflowInput.git`, followup commit marker helpers, unlocked fallback), `@lumpcode/cli` (`createCliGit`, `jsConfigToRunLumpInput` wiring, workflow docs), `@lumpcode/cli-types` (re-export `Git`). `@lumpcode/recipes` and `@lumpcode/dashboard` stay unchanged |

Implements umbrella decisions 10 and 11 from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

Today, workflow code that needs to fetch remote refs, make an intermediate commit, or push to another branch (such as a coordinator lump pushing to `feature/<umbrella>`) has to invoke raw `git` through `shell`. Raw `git` bypasses `gitCommonDirLock`, risks holding network calls under locks or racing concurrent worker processes, and has no guard against pushing the run's own work branch or mutating a shared-mode checkout. Both `workflow` and `followup` need one shared, locked `git` surface that kit helpers can accept as a parameter.

## Goals

1. Expose `git: Git<never>` on `WorkflowInput` using the exact same `Git<C>` interface that `FollowupInput` will reuse (`Git<FollowupContext<CV, RV, AO>>`).
2. Route all CLI `git` mutations (`fetch`, `commit`, `push`) through one canonical CLI factory (`createCliGit`) respecting `gitCommonDirLock` and the no-network-under-lock rule.
3. Make shared-mode `git` safe: never mutate the user's checkout or push to `origin` in `mode: 'shared'`.
4. Provide canonical helpers for the `- LUMP followup: <lump> - <context>` commit suffix and prove that `lumpcode status` and open-branch counting ignore it.

## Non-goals

- Implementing `followup` itself or `FollowupInput` (handled in `followup-api`).
- Wrapping read-only git commands (`git log`, `git diff`, `git status`) or local rebase/merge; those stay in `shell`.
- Changing how `runLump` commits and pushes the run's own `LUMP:` markers at the end of a workflow.

## User stories / use cases

- As a lump author, I call `await git.fetch(['dev'])`, `await git.commit({ message })`, and `await git.push({ to: 'feature/my-umbrella' })` inside `workflow` without racing other worker processes.
- As a lump author testing a workflow locally in shared mode, `git.fetch()` refreshes remote-tracking refs while `git.commit()` and `git.push()` warn and do nothing so my checkout stays untouched.
- As a recipe kit author, I write helpers taking `git: Git` that work identically whether called from `workflow` or `followup`.

## Proposed behavior and UX

### Public types (`@lumpcode/core`, re-exported by `@lumpcode/cli-types`)

```ts
export interface Git<C = never> {
  /** Refreshes `refs/remotes/origin/*` (or only `refs` when given) without holding the git lock during network I/O. */
  fetch(refs?: string[]): Promise<void>;
  /** Stages all changes (`git add -A`) and commits when staged diff is non-empty. */
  commit(input: { message: string; context?: C }): Promise<{ committed: boolean }>;
  /** Pushes `HEAD` to `origin` on `to` (defaults to pushed branch in followup; required in workflow). */
  push(input?: { to?: string; force?: boolean }): Promise<void>;
}
```

- `WorkflowInput<V, CV, AO>` adds `git: Git<never>`. Because `C` appears only in the input position of `commit`, `Git<FollowupContext<...>>` is assignable to `Git<never>`, so kit helpers typed `(git: Git)` accept both `WorkflowInput.git` and `FollowupInput.git`.
- `RunLumpInput` adds an optional `createGit?: (input: CreateGitInput) => Git<never>` (omitted from `LumpJsConfig`, matching `gitAddCommitFn` / `gitPushFn`).

### Followup commit marker helpers (`@lumpcode/core`)

Single canonical owner: `packages/core/src/helpers/followupCommitMarker/main.ts` (re-exported from `@lumpcode/core`).

- Constant: `LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: '`.
- `formatFollowupCommitMessage({ message, lumpName, contextName }) -> string`:
  - Appends ` - LUMP followup: <lumpName> - <contextName>` to the **first line** of `message` (trimming trailing whitespace on line 1, preserving any blank line and body lines verbatim).
  - Never contains `LUMP: `.
- `parseFollowupCommitContexts({ message, lumpName }) -> string[]`:
  - Extracts every `<contextName>` after `LUMP followup: <lumpName> - ` anywhere in `message` (end-bounded on `[A-Za-z0-9_-]`, matching `contextNamesAfterLumpPrefix`), so markers survive rebase and squash.

### Method contracts (`createCliGit`, canonical CLI owner)

Single canonical owner: `packages/apps/cli/src/utils/createCliGit/main.ts`. Callers (`jsConfigToRunLumpInput` and later `followup-api`) must use `createCliGit` and never reimplement `Git` methods inline.

```ts
export interface CreateCliGitInput<C = never> {
  projectRoot: ProjectRoot;
  workspacePath: WorkspacePath;
  gitLock?: GitCommonDirLockContext;
  lumpName: LumpName;
  mode?: Mode;
  logger: Logger;
  role: 'workflow' | 'followup';
  /** The run's work branch (`lump/<lump>/<suffix>`), refused by `workflow` pushes. */
  workBranch?: BranchName;
  /** The run's pushed branch (`followup` role only; undefined when nothing was pushed). */
  pushedBranch?: BranchName;
  /** Local + on-disk record closure check (`followup` role only; zero network, never acquires git lock). */
  isClosedLocal?: () => Promise<boolean>;
  /** Fresh remote closure check (`followup` role only; runs outside `gitCommonDirLock` right before pushing `pushedBranch`). */
  isClosedRemote?: () => Promise<boolean>;
  /** Extracts context name from `C` when `context` is passed to `commit`. */
  resolveContextName?: (context: C) => string;
}
```

| Method | Dedicated mode (`role: 'workflow'`) | Dedicated mode (`role: 'followup'`) | Shared mode (`mode: 'shared'`) |
| --- | --- | --- | --- |
| `fetch(refs?)` | Calls `refreshRemoteTrackingRefs({ projectRoot, branches: refs, gitLock })` (no network under lock). Rejects on git error. Empty `refs: []` is a no-op. | Same as workflow. | Same as dedicated (updates `refs/remotes/origin/*` via mirror refs; never touches working tree or local branches). |
| `commit({ message, context? })` | Rejects if `message.trim()` is empty. Under `gitCommonDirLock`: `git add -A`, check staged diff (`git diff --cached --quiet`); if clean return `{ committed: false }`, else `git commit -m <message>` and return `{ committed: true }`. | Checks `isClosedLocal` **before** acquiring `gitCommonDirLock` (zero network; rejects `Cannot commit: followup is closed` if true). Formats message with `formatFollowupCommitMessage` when `context` is passed. Then same locked `git add -A` + non-empty `git commit`. | Logs one warning (`git.commit is a no-op in shared mode; working tree left untouched`) and returns `{ committed: false }` without staging or committing. |
| `push({ to?, force? })` | `to` is required (reject if omitted/empty). Rejects if `!isBranchName(to)`. Rejects if `to === workBranch` (`git.push cannot push the run's own work branch "<workBranch>"`). Under `gitCommonDirLock`: `git push [--force] origin HEAD:refs/heads/<to>` with `DEFAULT_GIT_NETWORK_TIMEOUT_MS` timeout (`--force` only when `force === true`). | Defaults `to` to `pushedBranch`; rejects if both are undefined (`git.push requires "to" when the run pushed nothing`). Validates `isBranchName(to)`. When `to === pushedBranch`: checks `isClosedLocal` first, then runs `isClosedRemote` **outside `gitCommonDirLock`** right before acquiring the lock so a branch merged or deleted mid-turn is never resurrected (rejects `Cannot push to "<to>": followup is closed`). Under `gitCommonDirLock`: `git push [--force] origin HEAD:refs/heads/<to>` with `DEFAULT_GIT_NETWORK_TIMEOUT_MS` timeout. | Logs one warning (`git.push is a no-op in shared mode`) and returns without touching `origin`. |

- The git lock is acquired only for the duration of `commit` or `push`, never held across agent turns or network fetches.
- When `workflow` calls `git.commit({ message })` and later returns `push: false`, core's existing `gitDiscardFn` resets the worktree back to `headBeforeContext`, discarding the unpushed local commit as expected. Any earlier `git.push({ to: otherBranch })` remains on `otherBranch`.
- Core fallback (when `RunLumpInput.createGit` is omitted in direct `@lumpcode/core` callers): provides an unlocked `Git<never>` over `workspacePath` with the same validation and return shapes (`fetch` uses `git fetch origin ...`, `commit` uses `git add -A` + staged check, `push` requires `to`, refuses `branchName`, pushes `HEAD:refs/heads/<to>`).

## Technical approach

1. **`packages/core/src/types/Git.ts`** (new) and **`packages/core/src/types/index.ts`**: define and export `Git<C = never>` and `CreateGitInput`.
2. **`packages/core/src/types/Workflow.ts`**, **`packages/core/src/usages/runLump/main.ts`**, **`packages/core/src/helpers/createWorkflowRuntime/main.ts`**, **`packages/core/src/helpers/runContextList/contextWorkflow.ts`**: thread `createGit` into `WorkflowInput.git`, with core's unlocked fallback when `createGit` is omitted.
3. **`packages/core/src/helpers/followupCommitMarker/main.ts`** (new) and **`packages/core/src/helpers/index.ts`**: implement `LUMP_FOLLOWUP_COMMIT_PREFIX`, `formatFollowupCommitMessage`, and `parseFollowupCommitContexts`.
4. **`packages/apps/cli/src/utils/createCliGit/main.ts`** (new) and **`packages/apps/cli/src/utils/index.ts`**: implement `createCliGit` using `refreshRemoteTrackingRefs` and `withGitCommonDirLock`.
5. **`packages/apps/cli/src/types/LumpJsConfig.ts`** and **`packages/apps/cli/src/utils/jsConfigToRunLumpInput/main.ts`**: omit `createGit` from `LumpJsConfig` and wire `createCliGit` with `role: 'workflow'`, `mode`, `workBranch`, and `gitLock`.
6. **`packages/apps/cli/cli-types/src/types.ts`**: re-export `Git` from `@lumpcode/core`.

## Testing strategy

- **Unit (`packages/core`)**:
  - `formatFollowupCommitMessage` (single-line and multi-line messages; output never contains `LUMP: `) and `parseFollowupCommitContexts` (end-bounded matching, multiple markers after squash/rebase).
  - Type-level test verifying `Git<FollowupContextShape>` is assignable to `Git` (`Git<never>`).
- **Integration with real git fixtures in `os.tmpdir()` (`packages/apps/cli`)**:
  - `createCliGit` in dedicated `workflow` role: `fetch` updates `refs/remotes/origin/*` via mirror refs; `commit` returns `{ committed: false }` on clean tree and `{ committed: true }` with untracked/modified files (`git add -A`); `push({ to })` pushes `HEAD` to `origin/<to>`, refuses missing `to`, refuses pushing the run's own `workBranch`, rejects non-fast-forward without `force: true` and succeeds with `force: true`.
  - `createCliGit` in `followup` role: defaults `to` to `pushedBranch`, rejects missing `to` when `pushedBranch` is undefined, appends `- LUMP followup: <lump> - <context>` when `context` is passed, checks `isClosedLocal` with zero network on `commit`, runs `isClosedRemote` outside `gitCommonDirLock` right before pushing `pushedBranch` (preventing resurrection of a deleted remote branch without deadlocking the git lock), and skips `pushedBranch` closure checks when pushing to a different branch `to !== pushedBranch`.
  - `createCliGit` in `shared` mode: `fetch` refreshes tracking refs; `commit` logs a warning, returns `{ committed: false }`, and leaves the working tree and index untouched; `push` logs a warning and leaves `origin` untouched.
  - Status & open-branch isolation test: a branch carrying only `- LUMP followup: <lump> - <context>` commits (or additional followup commits on a pushed branch) leaves `getContextStatuses` and `countOpenLumpBranches` unchanged.
  - End-to-end `runLump` integration: workflow uses `git.commit` + `git.push({ to: otherBranch })` and returns `{ push: false }`; `otherBranch` has the commit and the worktree resets cleanly.

## Docs updates

- Update [packages/apps/cli/DOCS/author/workflows.md](../../../../../../../../packages/apps/cli/DOCS/author/workflows.md) to document `git` on `WorkflowInput` (`fetch`, `commit`, `push`), its dedicated-mode rules (`to` required, refuses the run's own work branch), and its shared-mode behavior (`fetch` works, `commit`/`push` warn and no-op).

## Acceptance criteria

- `WorkflowInput.git` is available in every workflow and typed as `Git<never>` in `@lumpcode/core`, `@lumpcode/cli-types`, and `lumpcode`; a helper typed `(git: Git)` accepts both `WorkflowInput.git` and `Git<{ context: { name: string } }>`.
- In dedicated mode, `git.fetch`, `git.commit`, and `git.push` execute under the documented lock rules, reject invalid or forbidden targets, and never create empty commits.
- In shared mode, `git.fetch` updates remote-tracking refs while `git.commit` returns `{ committed: false }` and `git.push` no-ops with warnings, leaving the checkout and `origin` untouched.
- A commit formatted with `formatFollowupCommitMessage` ends its first line with `- LUMP followup: <lump> - <context>`, never matches `LUMP: `, and does not change `lumpcode status` or `countOpenLumpBranches`.
- No duplicate `Git` implementation exists outside `createCliGit` in `@lumpcode/cli` (and core's unlocked default fallback).
