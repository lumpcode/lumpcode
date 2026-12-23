# Requirements: Workspace handover (`workspace-handover`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **29** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (`pushBranchChanges` returning `'gitPushFailed'` in `RunLumpFailureReason`), `@lumpcode/cli` (primary: `workerPaths`, new `followupWorktree` util, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, `cleanupWorkerLeftovers`, `commands/clean`, `runExecutor`). `@lumpcode/cli-types`, `@lumpcode/recipes` stay unchanged |

Implements umbrella decision 15 from [../../requirements.md](../../requirements.md). Note: `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` removal lives in top-level `remove-post-teardown-hook` (after a nightly ships `openPr`), so this ticket leaves `postTeardownWorkspace*` untouched.

## Problem statement and motivation

`runExecutor` removes its execution worktree and local `lump/*` branch on every exit, worker cleanup deletes any worktree whose owner PID is dead and any unattached `lump/*` branch, `lumpcode clean` falls back to `fs.rm` on locked worktrees, and core's `pushBranchChanges` swallows push errors so `runExecutor` cannot tell if `git push` actually succeeded. A followup host needs its worktree preserved at `.lumpcode/worktrees/<workBranch>/` for as long as its followup record exists, recreated at the exact same path if wiped, and never handed over after a failed push.

## Goals

1. Create one canonical owner (`followupWorktree`) for followup worktree protection, relocking, recreation, and removal.
2. Protect handed-over worktrees and local branches across every cleanup/claim path (`claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, and `lumpcode clean`).
3. Fail `runLump` with `reason: 'gitPushFailed'` when `pushBranchChanges` fails so `runExecutor` never marks a failed push `pushed` or hands over a followup for an unpushed branch.
4. Wire a `handoverFollowup` seam in `runExecutor` so eligible dedicated runs (pushed or all-`notPushed`) preserve the worktree when handover succeeds, while all other runs remove it as today.

## Non-goals

- Creating followup records, spawning the detached host, or running the close sequence (handled in `followup-host`).
- Adding `followup` to `LumpJsConfig` or `FollowupInput` (handled in `followup-api`).
- Removing or renaming `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` (handled in top-level `remove-post-teardown-hook`).

## Proposed behavior and UX

### Followup directory path (`workerPaths`)

Add `workerFollowupsDirPath({ globalConfigFolderPath, projectName })` in `packages/apps/cli/src/utils/workerPaths/main.ts` returning `~/.lumpcode/workers/<project>/followups`.

### Canonical owner: `packages/apps/cli/src/utils/followupWorktree/main.ts`

Every cleanup and claim module must call `followupWorktree` and must never inspect `followups/` directly.

- **`listProtectedFollowupWorktrees({ globalConfigFolderPath, projectName, logger? })`**:
  - Reads `*.json` (ignoring dotfiles / `.tmp`) in `workerFollowupsDirPath`; returns empty sets on `ENOENT`.
  - Extracts `id` (falling back to filename stem if JSON is unreadable so a transient read race never destroys a live worktree), `workBranch`, and normalized `workspacePath` (`realpath` fallback to `path.resolve`).
  - Returns `{ executionIds: ReadonlySet<string>; worktreePaths: ReadonlySet<string>; branches: ReadonlySet<string> }`.
- **`isWorktreeProtectedByFollowup({ protectedSet, lumpExecutionId?, worktreePath?, branch? })`**: true if any supplied key matches `executionIds`, normalized `worktreePaths`, or `branches`.
- **`ensureFollowupWorktree(input)`**:
  - Input: `{ projectRoot, worktreePath, workBranch, baseBranch, pushed, owner: ProcessOwner, lumpExecutionId, envFiles, refreshCommand?, gitLock, logger, signal?, closing?: boolean }`.
  - Existing worktree on `workBranch`: under `gitCommonDirLock`, updates lock reason (`git worktree unlock` then `git worktree lock --reason <json>` inside the single lock section) and returns `success({ recreated: false, missing: false })`.
  - Missing, detached, or on another branch:
    1. Target ref: `pushed ? workBranch : baseBranch`. Refresh `origin/<target>` outside `gitCommonDirLock` via `refreshRemoteTrackingRefs`.
    2. If `refs/remotes/origin/<target>` is absent and `closing === true`, log warning and return `success({ recreated: false, missing: true })` so close converges instead of failing on a deleted remote branch.
    3. Under `gitCommonDirLock`: remove any unlisted leftover folder at `worktreePath`, run `git worktree prune`, switch+relock if detached/wrong branch, else `git worktree add --lock --reason <json> -B <workBranch> <worktreePath> origin/<target>`.
    4. Outside `gitCommonDirLock`: run `copyEnvFiles`, `removeEnvFilesNotIgnored`, and `runRefreshCommand` (when set), matching `runExecutor`. Return `success({ recreated: true, missing: false })`.
- **`removeFollowupWorktree({ projectRoot, worktreePath, workBranch, lumpExecutionId, gitLock })`**: wraps `removeExecutionWorktree` with `expectedLumpExecutionId`; called only during followup close before removing the record.

### Protection across cleanup, claim, and `clean`

Every call site checks `listProtectedFollowupWorktrees` (even when the owning PID is dead, because a crashed host may await relaunch):

- Executor hands over worktree at `.lumpcode/worktrees/lump/L/C` and exits (`pid` now dead)
- Then supervisor cleanup or `lumpcode clean` runs while `followups/<id>.json` exists
- So the worktree and local branch are skipped until followup close removes the record

| Module | Behavior when protected by a followup record |
| --- | --- |
| `claimExecutionWorktreePath` | Returns `success({ status: 'busy', message: 'worktree busy: <path> is held by followup <id>' })` without killing or removing. |
| `killExecutionLeftovers` | Kills dead process groups / systemd scopes in `leftovers.calls`, but skips `removeExecutionWorktree`. |
| `removeStaleExecutionWorktrees` | Skips any worktree matching `owner?.lumpExecutionId`, `path`, or `branch`. |
| `pruneLocalBranches` | Skips any local `lump/*` branch in `protected.branches`, even if its worktree is currently absent. |
| `commands/clean` | Skips protected branches/worktrees (never falls through to `fs.rm`) and prints a message directing the operator to `lumpcode followup-close <id>`. |

### Core `gitPushFailed` failure reason

Core currently logs `gitPushFn` errors and returns `void`, masking failed pushes from `runExecutor`.
- Add `'gitPushFailed'` to `RunLumpFailureReason` (`packages/core/src/types/RunLumpFailureReason.ts`).
- `pushBranchChanges` (`packages/core/src/helpers/runContextList/gitHooks.ts`) returns `Failure<RunLumpFailureData> | undefined` (matching `commitContextChanges` / `discardContextChanges`) and `runContextList` propagates it as `runFailure`.
- Update `.agents/memory/domain/engine-lifecycle.md`.

### Handover seam in `runExecutor`

- `RunExecutorInput` adds optional `handoverFollowup` (wired to real spawn in `followup-host`).
- Invoked after `runLump` returns `success`, **only when**: `jsConfig` has function-valued `followup`, `contextResults.length > 0`, every entry has `outcome === 'pushed' || outcome === 'notPushed'`, `!signal.aborted`, and `process.platform !== 'win32'`.
- Input: `{ lumpExecution, resolved, branch, worktreePath, contextResults, pushed, executedSha, logger, globalConfigFolderPath, projectRoot }`.
- On `success({ handedOver: true })`: skips `removeExecutionWorktree` in `cleanupExecutionWorktreeBestEffort` (still flushes/disposes `state.tracker`).
- When absent, `{ handedOver: false }`, or failing (logs error): removes the worktree as today so no orphan leaks.
- On Windows (`process.platform === 'win32'`) with `followup`: logs one warning (`Followup is not supported on Windows; skipping followup and removing worktree`) and removes the worktree.

## Technical approach

1. **`packages/core/src/types/RunLumpFailureReason.ts`**, **`packages/core/src/helpers/runContextList/gitHooks.ts`**, **`main.ts`**: add `'gitPushFailed'` and propagate `pushBranchChanges` failures (update `packages/core/src/helpers/runContextList/testing/general.unit.test.ts` and `.agents/memory/domain/engine-lifecycle.md`).
2. **`packages/apps/cli/src/utils/workerPaths/main.ts`**: add `workerFollowupsDirPath`.
3. **`packages/apps/cli/src/utils/followupWorktree/main.ts`** (new) and **`packages/apps/cli/src/utils/index.ts`**: implement `listProtectedFollowupWorktrees`, `isWorktreeProtectedByFollowup`, `ensureFollowupWorktree`, and `removeFollowupWorktree`.
4. **`claimExecutionWorktreePath`**, **`killExecutionLeftovers`**, **`removeStaleExecutionWorktrees`**, **`pruneLocalBranches`**, **`cleanupWorkerLeftovers`**, **`commands/clean`**: thread `{ globalConfigFolderPath, projectName }` (optional with `gitLock` fallback for existing unit tests) and guard via `followupWorktree`.
5. **`packages/apps/cli/src/utils/runExecutor/main.ts`**: add `handoverFollowup` seam, Windows warning, and `worktreeHandedOver` guard.

## Testing strategy

- **Unit (`packages/core`)**: update `general.unit.test.ts` to assert `runLump` returns `failure({ reason: 'gitPushFailed' })` when `gitPushFn` fails.
- **Integration with real bare remote + checkout in `os.tmpdir()` (`packages/apps/cli`)**:
  - `listProtectedFollowupWorktrees`: missing dir -> empty; valid record protects `id`, normalized `workspacePath`, `workBranch`; corrupt `<id>.json` still protects `id` from filename stem.
  - Protection across all 5 paths: dead-owner worktree with active followup record is kept by `claimExecutionWorktreePath` (`busy`), `killExecutionLeftovers` (calls killed, worktree kept), `removeStaleExecutionWorktrees`, `pruneLocalBranches` (even with folder missing), and `lumpcode clean` (skipped with `followup-close` hint, no `fs.rm`). Removing the record lets cleanup delete worktree and branch.
  - `ensureFollowupWorktree`: relock in place (`recreated: false`); recreate missing for `pushed: true` (`origin/<workBranch>`) and `pushed: false` (`origin/<baseBranch>`) with `copyEnvFiles` + `refreshCommand`; `closing: true` with deleted `origin/<workBranch>` returns `success({ recreated: false, missing: true })`.
  - `runExecutor` handover: pushed and all-`notPushed` eligible runs keep worktree when `handoverFollowup` returns `{ handedOver: true }`; throw, abort, `gitPushFailed`, zero ran contexts, no `followup`, or failing handover removes worktree and local branch.

## Acceptance criteria

- All 5 cleanup/claim paths (`claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, `lumpcode clean`) preserve a handed-over worktree and local `lump/*` branch while its record exists, and remove them once the record is gone.
- `pushBranchChanges` fails `runLump` with `reason: 'gitPushFailed'`, preventing failed pushes from being marked `pushed` or handed over.
- `ensureFollowupWorktree` relocks in place, recreates missing worktrees at the exact same path with `copyEnvFiles` + `refreshCommand`, and returns `{ recreated: false, missing: true }` when `closing: true` and `origin/<workBranch>` is absent.
- No module outside `followupWorktree` reads `followups/` directly to check worktree or branch protection.
