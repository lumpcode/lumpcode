# Learnings

## Expected

From `desc.yml` (stages `testImpl`, `impl`) and `requirements.md`. Neither this ticket nor the `followup` parent has a `testPlan.md` or `expect.yml`. The testImpl stage writes skipped tests for:

- core: `runLump` fails with `reason: 'gitPushFailed'` when `gitPushFn` fails (update `general.unit.test.ts`).
- `listProtectedFollowupWorktrees` / `isWorktreeProtectedByFollowup`: missing dir gives empty sets; a record protects `id`, normalized `workspacePath` and `workBranch`; a corrupt `<id>.json` still protects the id from the filename stem.
- All 5 cleanup/claim paths keep a dead owner's handed-over worktree and branch while the record exists and remove them once it is gone.
- `ensureFollowupWorktree`: relocks in place; recreates for `pushed: true` / `false` with `copyEnvFiles` + `refreshCommand`; `closing: true` with `origin/<workBranch>` deleted returns `{ recreated: false, missing: true }`.
- `runExecutor` handover: pushed and all-`notPushed` runs keep the worktree; throw, abort, `gitPushFailed`, zero ran contexts, no `followup`, or a failing handover remove it.

The impl stage makes those tests pass and unskips them: core `gitPushFailed`, `workerFollowupsDirPath`, the new `followupWorktree` util, protection in the 5 cleanup/claim paths, and the `handoverFollowup` seam in `runExecutor`.

## Landed

### testImpl stage

That stage's marker commit is `012abc9e` (merged in #604). Every new test was `it.skip` / `describe.skip` with a `// workspace-handover: unskip in the impl stage.` comment:

- `packages/apps/cli/src/testing/followupRecordFixtures.ts` (new, type-checked): `writeFollowupRecord`, `removeFollowupRecord`, `followupsDirForTest`. It builds the path from `workerDirPath` so tests don't depend on the code under test.
- `packages/apps/cli/src/utils/followupWorktree/integration.test.ts` (new, 11 tests). Covers list/isProtected, ensure (relock, recreate ×2, leftover folder, detached worktree, closing + deleted remote) and `removeFollowupWorktree` (own vs other `lumpExecutionId`).
- `packages/apps/cli/src/utils/workerPaths/unit.test.ts` (new): `workerFollowupsDirPath`.
- `packages/apps/cli/src/utils/runExecutor/followupHandover.integration.test.ts` (new, 10 tests). The 521-line `runExecutor/integration.test.ts` was left as it is.
- One skipped test added to each of `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, `cleanupWorkerLeftovers` (`integration.test.ts`) and `commands/clean/unit.test.ts`.
- `packages/core/src/helpers/runContextList/testing/general.unit.test.ts`: the `it.each` "logs a push failure and stays successful" became the skipped `it.skip.each` "fails the run with gitPushFailed…" (same four failure cases; it also asserts teardown still runs and `contextResults` are reported).

### impl stage

The marker commit does not exist yet. These changes are in the working tree:

- Core: `types/RunLumpFailureReason.ts` adds `'gitPushFailed'`. `helpers/runContextList/gitHooks.ts` `pushBranchChanges` now returns `Failure<RunLumpFailureData> | undefined`, and `helpers/runContextList/main.ts` assigns it to `runFailure`, so teardown still runs. The `GitPushFn.ts` JSDoc, the `gitPushFn` section of `packages/core/README.md`, and `.agents/memory/domain/engine-lifecycle.md` no longer say push failures are log-only.
- `utils/workerPaths/main.ts`: `workerFollowupsDirPath`.
- `utils/followupWorktree/{main,index}.ts` (new, exported from `utils/index.ts`): `listProtectedFollowupWorktrees`, `protectingFollowupId`, `isWorktreeProtectedByFollowup`, `ensureFollowupWorktree`, `removeFollowupWorktree`.
- `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees` and `pruneLocalBranches` take optional `globalConfigFolderPath` / `projectName`, which default to the `gitLock` fields, and skip what a record protects. `cleanupWorkerLeftovers` passes both to all three of its cleanup calls.
- `commands/clean/main.ts`: `withoutFollowupBranches` drops protected branches from both the remote and local delete lists. Each one gets a `Skipped "<branch>": followup <id> still holds it; run \`lumpcode followup-close <id>\`…` message, and success messages include these lines.
- `utils/runExecutor/handover.ts` (new): `HandoverFollowupInput`, `HandoverFollowupFn`, and `handoverFollowupBestEffort` (eligibility, Windows warning, error logging). `utils/runExecutor/main.ts` adds `RunExecutorInput.handoverFollowup` and an `ExecutorState` type that records `handover: { hasFollowup, contextResults }` after `runLump` succeeds. A `worktreeHandedOver` flag skips `removeExecutionWorktree` in `cleanupExecutionWorktreeBestEffort`.
- Test files: only the unskips. In `followupWorktree/integration.test.ts`, the lazy `import()` and the local `FollowupWorktreeModule` type became a static `import * as followupWorktree from './main'`. `workerPaths/unit.test.ts` dropped its cast.

Checks: `npm run check-types` and `npm run lint` are clean. Core has 384 tests passing. The CLI has 1786 passing; its remaining skips belong to other tickets. `test:e2e:ci` passed 73 tests. The CLI tests resolve `@lumpcode/core` from `dist`, so core had to be rebuilt (`npm run build -w=@lumpcode/core`) before the `runExecutor` push-rejection test passed.

## Gap

- No Windows-warning test for `runExecutor`. Faking `process.platform` would also change `killExecutionLeftovers` and `runRefreshCommand` behavior mid-run, so the warning is left untested. The warning fires whenever a lump with `followup` runs on Windows, even when the run would not have been eligible.
- `ProtectedFollowupWorktrees` has a `followups` list on top of the three sets in the requirements. There is also an extra export, `protectingFollowupId`, because `claim` and `clean` messages must name the record id, and a boolean cannot provide it. `isWorktreeProtectedByFollowup` is async and normalizes `worktreePath` itself, so callers can pass raw paths.
- `listProtectedFollowupWorktrees` accepts `projectName: undefined` and then returns empty sets. This covers the "optional with `gitLock` fallback" case, because `GitCommonDirLockContext.projectName` is optional.
- `lumpcode clean` now removes worktrees with `git worktree remove --force --force`, which overrides the lock. Without that, the test fails at the step after the record is removed: `fs.rm` deletes the folder, but git still lists the locked worktree, so `git branch -D` refuses to delete the branch.
- `ensureFollowupWorktree` adds `--no-track` to both `worktree add -B` and `switch -C`, so a `pushed: false` branch never tracks `origin/<baseBranch>`. It runs `copyEnvFiles` and `refreshCommand` after the detached/wrong-branch switch as well as after a fresh add. A missing target ref is a failure when `closing` is not `true`.
- No operator docs (`packages/apps/cli/DOCS`) for the `clean` skip message. `followup-close` does not exist until `followup-host`.

## Adjustments

- `./main` did not exist for `followupWorktree` during testImpl, so that stage loaded it lazily behind a local type. Impl replaced this with a static import, as planned. CLI test files are not type-checked (`tsconfig.typecheck.json` excludes `*.test.ts`), so the extra `globalConfigFolderPath` / `projectName` / `handoverFollowup` inputs need no casts beyond `as RunExecutorInput`.
- The test assumes the followup record `id` is the `lumpExecutionId`, because protection matches the record `id` against the worktree lock's `lumpExecutionId`.
- The tests pin some behavior the requirements leave open. Impl matches all of it:
  - `clean` returns success and keeps the remote branch as well as the local branch and worktree. It prints a message that names the branch and contains `lumpcode followup-close <id>`.
  - `ensureFollowupWorktree` writes a lock reason equal to `{ ...owner, lumpExecutionId }`, and switching a detached worktree reports `recreated: true`.
  - The `runExecutor` push-rejection case expects the `failed` message to mention `git push`. Core's message `Failed to git push on branch …` reaches `result.message` unchanged.
- The `clean` test checks "no `fs.rm` fallthrough" behaviorally (an untracked `in-progress.txt` in the worktree survives) instead of `vi.spyOn(fs, 'rm')`, which does not work reliably on the ESM `node:fs/promises` namespace.
- `LumpJsConfig` has no `followup` field yet (`followup-api`), so `runExecutor` detects it with `typeof (jsConfig as { followup?: unknown }).followup === 'function'`. `followup-api` should replace this with the typed field.

## Review

### Problems found and fixed

- **`removeStaleExecutionWorktrees` could delete a worktree that had just been handed over** (implementation error). It read the followup records once, before the loop, and checked each owner's liveness later (`utils/removeStaleExecutionWorktrees/main.ts`). Failing interleaving: the scan reads the records (none yet), the executor writes its record and exits, then the scan sees a dead owner and removes the worktree and branch. Fix: read the records per candidate, after the owner is known dead. An executor writes its record before it exits, so a dead owner's record is always visible by then. Test: `removeStaleExecutionWorktrees/followupRace.integration.test.ts` mocks `isOwnerProcessLive` so the record is written during the liveness check. It fails on the old ordering.
- **A failed or killed recreation was never prepared again** (spec gap). `ensureFollowupWorktree` added the worktree already locked with the final reason, then ran `copyEnvFiles` and `refreshCommand`. If `refreshCommand` failed (for example, no network) or the host was killed during it (OOM in `npm i`), the next call found the worktree on `workBranch`, only relocked it, and returned success. The host then ran without env files or dependencies. Fix: `worktree add` and the detached/wrong-branch switch now lock with `{ ...reason, preparing: true }`. The final reason is written under the git lock only after the env files and refresh succeed. A worktree still marked `preparing` goes back through the recreate path, so preparation runs again. Test: "prepares a recreated worktree again on the next call when its refreshCommand failed" in `followupWorktree/integration.test.ts`. It fails without the `isPreparing` check.

### Checked and found sound

- kill -9 of the executor before it writes the record: the worktree is not protected, and the dead-executor cleanup removes it. That is correct, because no followup exists.
- kill -9 after it writes the record: the worktree stays locked by the dead executor, and the record protects it by id and path in all 5 paths.
- `claimExecutionWorktreePath` has the same record-versus-liveness interleaving but is already safe. Its `killExecutionLeftovers` re-reads the records after it sees the owner dead, and the claim then reports `busy`. Covered by `claimExecutionWorktreePath/followupRace.integration.test.ts`.
- `killExecutionLeftovers` in `cleanupWorkerLeftovers`: the caller checks liveness first, then the records are read. The order is safe.
- `pruneLocalBranches` reads the records before the git lock. While the record is being written, the worktree still exists, so its branch counts as checked out and is skipped either way.
- An abort during `handoverFollowup` keeps the worktree if the handover succeeds. That matches the record now existing; removing the worktree would break the followup.
- Outside the changed files, no other code removes execution worktrees or `lump/*` branches. Checked `cleanDiscoverySlots` (slots only), `cancel`, `recoverExecutionOrphans` and `stop`. No module other than `followupWorktree` reads `followups/`.
- `clean --force --force`: before this change, a locked worktree was already deleted by the `fs.rm` fallthrough, live owner or not. This change does not make `clean` more destructive; git now also forgets the worktree.
- Core `gitPushFailed`: `runFailure` is assigned before teardown, so teardown still runs. `runExecutor` throws on `!runResult.success` before it sets `state.handover`, so a failed push never hands over.
- Eligibility (function `followup`, at least one context ran, all `pushed`/`notPushed`, not aborted, not win32) matches the spec. Each exclusion has a test in `followupHandover.integration.test.ts`. Only the Windows case has none (see Gap).
- Simplification: `protectingFollowupId` is needed for the record id in the `claim`/`clean` messages. `isWorktreeProtectedByFollowup` and the three sets are named by the spec. The `gitLock` fallbacks keep existing callers unchanged. Nothing removable was found.
