# Requirements: Workspace handover (`workspace-handover`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **29** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (`pushBranchChanges` returning `'gitPushFailed'` in `RunLumpFailureReason`), `@lumpcode/cli` (primary: `workerPaths`, new `followupWorktree` util, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, `cleanupWorkerLeftovers`, `commands/clean`, `runExecutor`). `@lumpcode/cli-types`, `@lumpcode/recipes` stay unchanged |

Implements umbrella decision 15 from [../../requirements.md](../../requirements.md). Note: `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` removal is intentionally deferred to top-level `remove-post-teardown-hook` (after a nightly ships `openPr`), so this ticket does not modify or defer `postTeardownWorkspace*`.

## Problem statement and motivation

Today `runExecutor` removes its execution worktree and local `lump/*` branch on every exit path, and worker cleanup (`claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`) deletes any execution worktree whose owner PID is dead and any unattached `lump/*` local branch. A followup host runs in its own detached process after the executor exits and may crash and be relaunched later. It needs the executor's prepared worktree to stay intact at `.lumpcode/worktrees/<workBranch>/` for as long as its followup record exists, and to be recreated at that exact same path if a reboot or manual deletion removes it.

## Goals

1. Provide a single canonical module (`followupWorktree`) that knows which worktrees, execution ids, and local branches are protected by an active followup record.
2. Prevent `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, and `lumpcode clean` from removing a handed-over worktree or its local branch while its followup record exists, even when the host PID is temporarily dead.
3. Make core's `pushBranchChanges` fail `runLump` with `reason: 'gitPushFailed'` instead of swallowing push errors, so `runExecutor` never hands over a `pushed: true` followup for an unpushed branch (and never marks a failed push `status: 'pushed'`).
4. Let `runExecutor` hand over its execution worktree without removing it when a dedicated run completes eligible contexts and handover succeeds, while keeping existing removal behavior for all other runs.
5. Provide `ensureFollowupWorktree` to relock an existing handed-over worktree for the live host, or recreate it at the exact same path (with `copyEnvFiles` and `refreshCommand`) when missing (skipping recreation when `closing: true` and `origin/<workBranch>` is already gone), and `removeFollowupWorktree` for followup close.

## Non-goals

- Creating followup records, spawning the detached host, or running the close sequence (handled in `followup-host`).
- Adding `followup` to `LumpJsConfig` or `FollowupInput` (handled in `followup-api`; `runExecutor` checks the runtime config object for a function-valued `followup` or uses its injected handover hook).
- Removing or renaming `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` (handled in top-level `remove-post-teardown-hook`).

## User stories / use cases

- As a worker running a lump with `followup`, the executor exits after push (or after `push: false` runs) without deleting `.lumpcode/worktrees/<workBranch>/`, so the followup host starts immediately in the prepared tree and resumes `lifespan: 'context'` sessions bound to that path.
- As a worker recovering from a host crash or machine reboot, supervisor cleanup does not delete the followup's worktree or branch before the supervisor relaunches the host; if the worktree folder was wiped, the host recreates it at the exact same path with `envFiles` and `refreshCommand` applied.
- As an operator running a lump without `followup`, worktree creation and removal behave identically to today.

## Proposed behavior and UX

### Followup directory path (`workerPaths`)

Add `workerFollowupsDirPath({ globalConfigFolderPath, projectName })` in `packages/apps/cli/src/utils/workerPaths/main.ts`:
- Returns `~/.lumpcode/workers/<project>/followups` (`path.join(workerDirPath(input), 'followups')`).

### Canonical owner: `packages/apps/cli/src/utils/followupWorktree/main.ts`

This module is the **single owner** of followup worktree protection, relocking, recreation, and removal. Cleanup utilities (`claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`) must call this module and must never read `followups/` directly.

1. **`listProtectedFollowupWorktrees({ globalConfigFolderPath, projectName, logger? })`**:
   - Reads `*.json` files (ignoring dotfiles / `.tmp`) in `workerFollowupsDirPath`. Returns empty sets when the directory does not exist (`ENOENT`).
   - Extracts `id` (falling back to filename stem if JSON is unreadable/partially written so a transient read never causes cleanup to destroy a live followup's worktree), `workBranch`, and normalized `workspacePath` (`realpath` fallback to `path.resolve`).
   - Returns `{ executionIds: ReadonlySet<string>; worktreePaths: ReadonlySet<string>; branches: ReadonlySet<string> }`.
2. **`isWorktreeProtectedByFollowup({ protectedSet, lumpExecutionId?, worktreePath?, branch? })`**:
   - True if any supplied key matches `executionIds`, normalized `worktreePaths`, or `branches`.
3. **`ensureFollowupWorktree(input)`**:
   - Input: `{ projectRoot, worktreePath, workBranch, baseBranch, pushed, owner: ProcessOwner, lumpExecutionId, envFiles, refreshCommand?, gitLock, logger, signal?, closing?: boolean }`.
   - Checks `findExecutionWorktree({ projectRoot, worktreePath })`:
     - **Present and on `workBranch`**: under `gitCommonDirLock`, updates the git worktree lock reason to `{ pid: owner.pid, startId: owner.startId, lumpExecutionId }` (`git worktree unlock` then `git worktree lock --reason <json>` inside the single lock section so no other Lumpcode process observes it unlocked). Returns `success({ recreated: false, missing: false })`.
     - **Present on another branch or detached, or absent**:
       1. Target remote branch: `pushed ? workBranch : baseBranch`.
       2. Refreshes `origin/<target>` outside the git lock via `refreshRemoteTrackingRefs({ projectRoot, branches: [target], gitLock, signal })`.
       3. Verify `refs/remotes/origin/<target>` exists: if absent and `closing === true`, log a warning and return `success({ recreated: false, missing: true })` so close converges cleanly without failing on an already-deleted remote branch.
       4. Under `gitCommonDirLock`: if an unlisted leftover folder exists at `worktreePath`, removes it; runs `git worktree prune`; if a worktree already exists at `worktreePath` (e.g. detached), switches it (`git switch -C <workBranch> origin/<target>`) and relocks it; otherwise creates parent dirs and runs `git worktree add --lock --reason <json> -B <workBranch> <worktreePath> origin/<target>`.
       5. Outside the git lock: runs `copyEnvFiles({ sourceRoot: projectRoot, targetRoot: worktreePath, patterns: envFiles, logger })`, `removeEnvFilesNotIgnored`, and `runRefreshCommand` (when `refreshCommand` is set), matching `runExecutor`.
       6. Returns `success({ recreated: true, missing: false })`.
4. **`removeFollowupWorktree({ projectRoot, worktreePath, workBranch, lumpExecutionId, gitLock })`**:
   - Calls `removeExecutionWorktree({ projectRoot, worktreePath, branch: workBranch, expectedLumpExecutionId: lumpExecutionId, gitLock })`. Used only by followup close cleanup (before removing the followup record).

### Protection across worker cleanup and claiming

Every call site passes `{ globalConfigFolderPath, projectName }` (already available in `gitLock` or caller inputs):

| Module | Behavior when protected by a followup record |
| --- | --- |
| `claimExecutionWorktreePath` | Before cleaning a dead-owner or unlocked worktree at `worktreePath`, checks `listProtectedFollowupWorktrees`. If protected, returns `success({ status: 'busy', message: 'worktree busy: <path> is held by followup <id>' })` and does not kill or remove it. |
| `killExecutionLeftovers` | Still kills dead process groups / systemd scopes in `leftovers.calls`, but skips `removeExecutionWorktree` when `lumpExecutionId` or `leftovers.worktreePath` is protected by a followup record. |
| `removeStaleExecutionWorktrees` | Skips any worktree under `.lumpcode/worktrees/` whose `owner?.lumpExecutionId`, `path`, or `branch` is protected. |
| `pruneLocalBranches` | Skips any local `lump/*` branch listed in `protected.branches`, even if its worktree is currently absent. |
| `commands/clean` | Checks `listProtectedFollowupWorktrees` before deleting any branch or worktree folder (never falls through to `fs.rm` on a protected worktree); skips protected entries and prints a message directing the operator to `lumpcode followup-close <id>`. |

### Core `gitPushFailed` failure reason

- In `@lumpcode/core` (`packages/core/src/types/RunLumpFailureReason.ts`, `packages/core/src/helpers/runContextList/gitHooks.ts`, `packages/core/src/helpers/runContextList/main.ts`):
  - Add `'gitPushFailed'` to `RunLumpFailureReason`.
  - `pushBranchChanges` returns `Failure<RunLumpFailureData> | undefined` (matching `commitContextChanges` and `discardContextChanges`): on push failure, logs the error and returns `{ success: false, data: { message, reason: 'gitPushFailed' } }` so `runLump` fails instead of succeeding with an unpushed branch.
  - Update `.agents/memory/domain/engine-lifecycle.md` to reflect `'gitPushFailed'`.

### Handover seam in `runExecutor`

- `RunExecutorInput` accepts an optional `handoverFollowup` callback (default: none until `followup-host` wires the real spawn):
  - Called after `runLump` returns `success`, **only when**:
    - `jsConfig` has a function-valued `followup`,
    - `contextResults.length > 0`,
    - every entry in `contextResults` has `outcome === 'pushed' || outcome === 'notPushed'` (no throw, no abort, no commit/discard failure),
    - `!signal.aborted`, and
    - `process.platform !== 'win32'`.
  - Input to `handoverFollowup`: `{ lumpExecution, resolved, branch, worktreePath, contextResults, pushed, executedSha, logger, globalConfigFolderPath, projectRoot }`.
  - When `handoverFollowup` returns `success({ handedOver: true })`, `runExecutor` sets `state.worktreeHandedOver = true` and skips `removeExecutionWorktree` in `cleanupExecutionWorktreeBestEffort` (still flushes and disposes `state.tracker`).
  - When `handoverFollowup` is absent, returns `{ handedOver: false }`, or fails (logs error), `runExecutor` removes the worktree as today so no worktree leaks.
  - On Windows (`process.platform === 'win32'`) when `jsConfig` has `followup`: logs one warning (`Followup is not supported on Windows; skipping followup and removing worktree`) and removes the worktree normally.

## Technical approach

1. **`packages/core/src/types/RunLumpFailureReason.ts`**, **`packages/core/src/helpers/runContextList/gitHooks.ts`**, **`packages/core/src/helpers/runContextList/main.ts`**: add `'gitPushFailed'` and propagate `pushBranchChanges` failures as `runFailure` in `runContextList` (update `packages/core/src/helpers/runContextList/testing/general.unit.test.ts` and `.agents/memory/domain/engine-lifecycle.md`).
2. **`packages/apps/cli/src/utils/workerPaths/main.ts`**: add `workerFollowupsDirPath`.
3. **`packages/apps/cli/src/utils/followupWorktree/main.ts`** (new) and **`packages/apps/cli/src/utils/index.ts`**: implement `listProtectedFollowupWorktrees`, `isWorktreeProtectedByFollowup`, `ensureFollowupWorktree` (with `closing?: boolean`), and `removeFollowupWorktree`.
4. **`packages/apps/cli/src/utils/claimExecutionWorktreePath/main.ts`**, **`killExecutionLeftovers/main.ts`**, **`removeStaleExecutionWorktrees/main.ts`**, **`pruneLocalBranches/main.ts`**, **`cleanupWorkerLeftovers/main.ts`**, **`packages/apps/cli/src/commands/clean/main.ts`**: thread `{ globalConfigFolderPath, projectName }` where needed (keep optional with `gitLock` fallback so existing unit tests without worker dirs keep passing) and call `followupWorktree` protection checks.
5. **`packages/apps/cli/src/utils/runExecutor/main.ts`**: add `handoverFollowup` seam, Windows warning, and `worktreeHandedOver` guard in `cleanupExecutionWorktreeBestEffort`.

## Testing strategy

- **Integration with real bare remote + checkout in `os.tmpdir()` (`packages/apps/cli`)**:
  - `listProtectedFollowupWorktrees`: missing dir returns empty sets; valid record protects `id`, normalized `workspacePath`, and `workBranch`; corrupt `<id>.json` still protects `id` from filename stem.
  - Protection tests: create a locked execution worktree with a dead owner PID and a matching followup record under `followups/<id>.json`; verify `claimExecutionWorktreePath` returns `busy`, `killExecutionLeftovers` kills dead calls without removing the worktree, `removeStaleExecutionWorktrees` skips it, `pruneLocalBranches` skips the branch even if the worktree folder is missing, and `lumpcode clean` skips the branch/worktree without calling `fs.rm` (printing a `followup-close` hint). Delete the record and verify cleanup removes the worktree and branch.
  - `ensureFollowupWorktree`:
    - Existing worktree on `workBranch`: relocks with the new host's `{ pid, startId, lumpExecutionId }`, returns `{ recreated: false, missing: false }`, preserves existing untracked files.
    - Missing worktree with `pushed: true`: recreates at the exact same path on `origin/<workBranch>`, copies `envFiles`, runs `refreshCommand`, returns `{ recreated: true, missing: false }`.
    - Missing worktree with `pushed: false`: recreates at the exact same path on `origin/<baseBranch>`, copies `envFiles`, runs `refreshCommand`, returns `{ recreated: true, missing: false }`.
    - Missing worktree with `closing: true` and deleted `origin/<workBranch>`: logs warning and returns `success({ recreated: false, missing: true })`.
  - Core & `runExecutor` handover tests:
    - Update `packages/core/src/helpers/runContextList/testing/general.unit.test.ts` to expect `runLump` failure with `reason: 'gitPushFailed'` when `gitPushFn` fails.
    - Eligible run (pushed, and all-`notPushed`) with `followup` + `handoverFollowup` returning `{ handedOver: true }` leaves the worktree and local branch intact on disk.
    - Run with workflow throw, abort, `gitPushFailed`, zero ran contexts, no `followup`, or failing `handoverFollowup` removes the worktree and local branch as today.

## Acceptance criteria

- While a followup record exists in `~/.lumpcode/workers/<project>/followups/<id>.json`, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, and `lumpcode clean` never remove its worktree or local `lump/*` branch, even when the owning PID is dead.
- Removing the followup record allows `removeFollowupWorktree` and supervisor cleanup to remove the worktree and local branch cleanly.
- `pushBranchChanges` fails `runLump` with `reason: 'gitPushFailed'` on push errors, so `runExecutor` never marks a failed push `pushed` or hands over a followup for an unpushed branch.
- `ensureFollowupWorktree` relocks an existing worktree in place without losing state, recreates a missing worktree at the exact same path from `origin/<workBranch>` (pushed) or `origin/<baseBranch>` (not pushed) with `copyEnvFiles` and `refreshCommand`, and skips recreation cleanly when `closing: true` and `origin/<workBranch>` is gone.
- `runExecutor` hands over the worktree on eligible dedicated runs (pushed or all-`notPushed`) when handover succeeds, and removes it on failures, aborts, zero ran contexts, or runs without `followup`.
- No code outside `followupWorktree` reads `followups/` directly to check worktree or branch protection.
