# Requirements: Shared `git` input (`git-input`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **29** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (primary: `Git<C>` type, `WorkflowInput.git`, followup commit marker helpers, unlocked fallback), `@lumpcode/cli` (`createCliGit`, `jsConfigToRunLumpInput` wiring, workflow docs), `@lumpcode/cli-types` (re-export `Git`). `@lumpcode/recipes` and `@lumpcode/dashboard` stay unchanged |

Implements umbrella decisions 10 and 11 from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

Workflow code that fetches remote refs, commits intermediate work, or pushes to another branch (such as a coordinator pushing to `feature/<umbrella>`) currently shells out to raw `git`. Raw `git` bypasses `gitCommonDirLock`, risks holding network calls under locks, and has no guard against pushing the run's own work branch or mutating a shared-mode checkout. Both `workflow` and `followup` need one shared, locked `git` surface that kit helpers can accept as a parameter.

## Goals

1. Expose `git: Git<never>` on `WorkflowInput` using the same `Git<C>` interface `FollowupInput` will reuse (`Git<FollowupContext<CV, RV, AO>>`).
2. Route all CLI `git` mutations through one canonical owner (`createCliGit`) respecting `gitCommonDirLock`, timeouts, and the no-network-under-lock rule.
3. Keep shared mode safe (no checkout mutations or pushes to `origin`).
4. Ship canonical `- LUMP followup: <lump> - <context>` helpers ignored by `lumpcode status` and open-branch counting.

## Non-goals

- Implementing `followup` or `FollowupInput` (handled in `followup-api`).
- Wrapping read-only git commands (`git log`, `git diff`, `git status`) or local rebase/merge; those stay in `shell`.
- Changing how `runLump` commits and pushes the run's own `LUMP:` markers at the end of a workflow.

## Proposed behavior and UX

### Public types (`@lumpcode/core`, re-exported by `@lumpcode/cli-types`)

One shared `Git<C>` lets recipe kit helpers accept `git: Git` and work in both `workflow` and `followup`.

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

- `WorkflowInput<V, CV, AO>` adds `git: Git<never>`. Because `C` is input-only in `commit`, `Git<FollowupContext<...>>` is assignable to `Git<never>`, so `(git: Git)` accepts both `WorkflowInput.git` and `FollowupInput.git`.
- `RunLumpInput` adds optional `createGit?: (input: CreateGitInput) => Git<never>` (omitted from `LumpJsConfig`).

### Followup commit marker helpers (`@lumpcode/core`)

Followup commits must attribute work back to a context without triggering `LUMP:` marker status or open-branch counting. Single canonical owner: `packages/core/src/helpers/followupCommitMarker/main.ts` (re-exported from `@lumpcode/core`).

- `LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: '`.
- `formatFollowupCommitMessage({ message, lumpName, contextName }) -> string`: appends ` - LUMP followup: <lumpName> - <contextName>` to line 1 of `message` (trimming trailing whitespace on line 1, keeping any body lines verbatim); never contains `LUMP: `.
- `parseFollowupCommitContexts({ message, lumpName }) -> string[]`: extracts every `<contextName>` after `LUMP followup: <lumpName> - ` anywhere in `message` (end-bounded on `[A-Za-z0-9_-]`, matching `contextNamesAfterLumpPrefix`), surviving rebase and squash.

### CLI implementation (`createCliGit`, canonical owner)

Single canonical CLI owner: `packages/apps/cli/src/utils/createCliGit/main.ts`. Callers (`jsConfigToRunLumpInput` and `followup-api`) must use `createCliGit` and never reimplement `Git` methods inline.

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

| Method | Dedicated (`workflow`) | Dedicated (`followup`) | Shared (`mode: 'shared'`) |
| --- | --- | --- | --- |
| `fetch(refs?)` | `refreshRemoteTrackingRefs({ projectRoot, branches: refs, gitLock })` (no network under lock). Empty `refs: []` is a no-op; rejects on git error. | Same as workflow. | Same as dedicated (updates `refs/remotes/origin/*` via mirror refs; never touches working tree or local branches). |
| `commit({ message, context? })` | Rejects empty trimmed `message`. Under `gitCommonDirLock`: `git add -A`, check `git diff --cached --quiet`; clean -> `{ committed: false }`, else `git commit -m <message>` -> `{ committed: true }`. | Checks `isClosedLocal` **before** `gitCommonDirLock` (zero network; rejects `Cannot commit: followup is closed`). Formats with `formatFollowupCommitMessage` when `context` is passed. Then same locked add+commit. | Logs warning (`git.commit is a no-op in shared mode; working tree left untouched`) and returns `{ committed: false }`. |
| `push({ to?, force? })` | `to` required; validates `isBranchName(to)`; refuses `to === workBranch` (`git.push cannot push the run's own work branch "<workBranch>"`). Under `gitCommonDirLock`: `git push [--force] origin HEAD:refs/heads/<to>` with `DEFAULT_GIT_NETWORK_TIMEOUT_MS` timeout (`--force` only when `force === true`). | Defaults `to` to `pushedBranch`; rejects if both undefined (`git.push requires "to" when the run pushed nothing`). Validates `isBranchName(to)`. When `to === pushedBranch`: checks `isClosedLocal`, then `isClosedRemote` **outside `gitCommonDirLock`** right before acquiring the lock (rejects `Cannot push to "<to>": followup is closed`). Then same locked push with `DEFAULT_GIT_NETWORK_TIMEOUT_MS`. | Logs warning (`git.push is a no-op in shared mode`) and returns without touching `origin`. |

Why `isClosedLocal` vs `isClosedRemote` (avoids network storms on `commit` and avoids resurrecting a deleted remote branch on `push`):
- Agent turn runs in `followup` while PR merges and `origin/<workBranch>` is deleted
- Then `git.commit` checks `isClosedLocal` only (zero network, no nested git lock)
- Then `git.push()` targeting `pushedBranch` runs `isClosedRemote` outside `gitCommonDirLock`
- So the deleted remote branch is detected before `git push` runs and is never recreated on `origin`

Additional rules:
- `gitCommonDirLock` is held only for `commit` and `push`, never across agent turns or `fetch`.
- If a workflow calls `git.commit({ message })` and returns `push: false`, core's `gitDiscardFn` resets back to `headBeforeContext`, discarding the unpushed commit while leaving any earlier `git.push({ to: otherBranch })` on `otherBranch`.
- Core fallback (when `RunLumpInput.createGit` is omitted): unlocked `Git<never>` over `workspacePath` with the same validation and return shapes.

## Technical approach

1. **`packages/core/src/types/Git.ts`** (new) and **`packages/core/src/types/index.ts`**: define and export `Git<C = never>` and `CreateGitInput`.
2. **`packages/core/src/types/Workflow.ts`**, **`packages/core/src/usages/runLump/main.ts`**, **`packages/core/src/helpers/createWorkflowRuntime/main.ts`**, **`packages/core/src/helpers/runContextList/contextWorkflow.ts`**: thread `createGit` into `WorkflowInput.git` with unlocked core fallback.
3. **`packages/core/src/helpers/followupCommitMarker/main.ts`** (new) and **`packages/core/src/helpers/index.ts`**: implement `LUMP_FOLLOWUP_COMMIT_PREFIX`, `formatFollowupCommitMessage`, and `parseFollowupCommitContexts`.
4. **`packages/apps/cli/src/utils/createCliGit/main.ts`** (new) and **`packages/apps/cli/src/utils/index.ts`**: implement `createCliGit` using `refreshRemoteTrackingRefs` and `withGitCommonDirLock`.
5. **`packages/apps/cli/src/types/LumpJsConfig.ts`** and **`packages/apps/cli/src/utils/jsConfigToRunLumpInput/main.ts`**: omit `createGit` from `LumpJsConfig` and wire `createCliGit` with `role: 'workflow'`.
6. **`packages/apps/cli/cli-types/src/types.ts`**: re-export `Git`.

## Testing strategy

- **Unit (`packages/core`)**:
  - `formatFollowupCommitMessage` (single-line, multi-line, never contains `LUMP: `) and `parseFollowupCommitContexts` (end-bounded, multi-marker after squash/rebase).
  - Type test: `Git<FollowupContextShape>` is assignable to `Git` (`Git<never>`).
- **Integration with real git fixtures in `os.tmpdir()` (`packages/apps/cli`)**:
  - `createCliGit` (`workflow` role): mirror-ref `fetch`; `commit` clean vs dirty (`add -A`); `push` to `origin/<to>`, rejecting missing `to` and own `workBranch`, non-fast-forward without vs with `force: true`.
  - `createCliGit` (`followup` role): default `to` to `pushedBranch`, reject missing `to` when unpushed, `- LUMP followup:` suffix, zero-network `isClosedLocal` on `commit`, `isClosedRemote` outside `gitCommonDirLock` before pushing `pushedBranch`, and skipping `pushedBranch` closure check when pushing to another branch.
  - `createCliGit` (`shared` mode): `fetch` updates tracking refs; `commit` returns `{ committed: false }` and `push` no-ops with warnings without touching checkout or `origin`.
  - Status & open-branch isolation: commits carrying `- LUMP followup: <lump> - <context>` leave `getContextStatuses` and `countOpenLumpBranches` unchanged.
  - `runLump` integration: `git.commit` + `git.push({ to: otherBranch })` with `{ push: false }` keeps the commit on `otherBranch` and resets the worktree.

## Docs updates

- Update [packages/apps/cli/DOCS/author/workflows.md](../../../../../../../../packages/apps/cli/DOCS/author/workflows.md) to document `WorkflowInput.git` (`fetch`, `commit`, `push`), dedicated-mode rules, and shared-mode dry-run behavior.

## Acceptance criteria

- `WorkflowInput.git` is typed as `Git<never>` across `@lumpcode/core`, `@lumpcode/cli-types`, and `lumpcode`, and accepts `Git<FollowupContextShape>` wherever `Git` is expected.
- Dedicated `fetch`, `commit`, and `push` honor lock ordering, timeout, validation, and non-empty commit guarantees; shared mode allows `fetch` while warning and no-oping `commit` and `push`.
- Followup commit messages never match `LUMP: ` and leave `lumpcode status` and `countOpenLumpBranches` unchanged.
- No duplicate `Git` implementation exists outside `createCliGit` in `@lumpcode/cli` (and core's unlocked fallback).
