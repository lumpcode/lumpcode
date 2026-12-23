# Learnings

## Expected

From `desc.yml` (stages `testImpl`, `impl`) and `requirements.md`. Neither this ticket nor the `followup` parent has a `testPlan.md` or `expect.yml`. The testImpl stage writes skipped tests for:

- core: `runLump` fails with `reason: 'gitPushFailed'` when `gitPushFn` fails (update `general.unit.test.ts`).
- `listProtectedFollowupWorktrees` / `isWorktreeProtectedByFollowup`: missing dir gives empty sets; a record protects `id`, normalized `workspacePath` and `workBranch`; a corrupt `<id>.json` still protects the id from the filename stem.
- All 5 cleanup/claim paths keep a dead owner's handed-over worktree and branch while the record exists and remove them once it is gone.
- `ensureFollowupWorktree`: relocks in place; recreates for `pushed: true` / `false` with `copyEnvFiles` + `refreshCommand`; `closing: true` with `origin/<workBranch>` deleted returns `{ recreated: false, missing: true }`.
- `runExecutor` handover: pushed and all-`notPushed` runs keep the worktree; throw, abort, `gitPushFailed`, zero ran contexts, no `followup`, or a failing handover remove it.

## Landed

The marker commit does not exist yet. These files are in the working tree, and every new test is `it.skip` / `describe.skip` with a `// workspace-handover: unskip in the impl stage.` comment:

- `packages/apps/cli/src/testing/followupRecordFixtures.ts` (new, type-checked): `writeFollowupRecord`, `removeFollowupRecord`, `followupsDirForTest`. It builds the path from `workerDirPath` so tests don't depend on the code under test.
- `packages/apps/cli/src/utils/followupWorktree/integration.test.ts` (new, 11 tests). Covers list/isProtected, ensure (relock, recreate ×2, leftover folder, detached worktree, closing + deleted remote) and `removeFollowupWorktree` (own vs other `lumpExecutionId`).
- `packages/apps/cli/src/utils/workerPaths/unit.test.ts` (new): `workerFollowupsDirPath`.
- `packages/apps/cli/src/utils/runExecutor/followupHandover.integration.test.ts` (new, 10 tests). The 521-line `runExecutor/integration.test.ts` was left as it is.
- One skipped test added to each of `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, `cleanupWorkerLeftovers` (`integration.test.ts`) and `commands/clean/unit.test.ts`.
- `packages/core/src/helpers/runContextList/testing/general.unit.test.ts`: the `it.each` "logs a push failure and stays successful" became the skipped `it.skip.each` "fails the run with gitPushFailed…" (same four failure cases; it also asserts teardown still runs and `contextResults` are reported).

Checks: eslint is clean on every touched file. The touched suites pass, with 28 new tests skipped in the CLI files and 4 in core. A brief local unskip showed the new tests fail for the right reasons (`./main` missing; branch pruned without protection).

## Gap

- No Windows-warning test for `runExecutor`. Faking `process.platform` would also change `killExecutionLeftovers` and `runRefreshCommand` behavior mid-run, so the warning is left untested.
- The `gitPushFailed` core test replaces the old success-on-push-failure case in `general.unit.test.ts` instead of sitting beside it. The two contradict each other, so the old behavior has no test until impl unskips the new one.

## Adjustments

- `./main` does not exist for `followupWorktree` yet, so its test loads the module lazily (`import(/* @vite-ignore */ modulePath)`) behind a local `FollowupWorktreeModule` type that records the expected API. Impl should switch to a static import. CLI test files are not type-checked (`tsconfig.typecheck.json` excludes `*.test.ts`), so the extra `globalConfigFolderPath` / `projectName` / `handoverFollowup` inputs need no casts beyond `as RunExecutorInput`.
- The test assumes the followup record `id` is the `lumpExecutionId`, because protection matches the record `id` against the worktree lock's `lumpExecutionId`.
- The tests pin some behavior the requirements leave open, which impl must match or change in the test:
  - `clean` returns success, keeps the remote branch as well as the local branch and worktree, and prints a message that names the branch and contains `lumpcode followup-close <id>`.
  - `ensureFollowupWorktree` writes a lock reason equal to `{ ...owner, lumpExecutionId }`, and switching a detached worktree reports `recreated: true`.
  - The `runExecutor` push-rejection case expects the `failed` message to mention `git push`.
- The `clean` test checks "no `fs.rm` fallthrough" behaviorally (an untracked `in-progress.txt` in the worktree survives) instead of `vi.spyOn(fs, 'rm')`, which does not work reliably on the ESM `node:fs/promises` namespace.
