# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`) and `requirements.md` ask for a shared `Git<C>` (`fetch`, `commit`, `push({ to, force })`) on `WorkflowInput` (`Git<never>`), reusable as `Git<FollowupContext>` by `followup`. The pieces:

- types in core and cli-types
- `RunLumpInput.createGit` with an unlocked core fallback
- `createCliGit` as the single CLI owner, with `workflow` and `followup` roles and shared-mode dry run
- `LUMP_FOLLOWUP_COMMIT_PREFIX`, `formatFollowupCommitMessage` and `parseFollowupCommitContexts`
- workflow guide docs

The testing strategy lists: core unit tests for the marker helpers, a `Git<FollowupContextShape>` → `Git` type test, real-git integration tests for each `createCliGit` role and for shared mode, status and open-branch isolation, and a `runLump` `push: false` + `git.push({ to: otherBranch })` case. There is no `testPlan.md` or `expect.yml` for this ticket or its parent.

## Landed

### testImpl stage

The testImpl stage (marker commit `LUMP: backlog - followup-git-input_testImpl`) added skipped tests, plus stubs that throw `not implemented` so the suites compile:

- Core stubs and types:
  - `packages/core/src/types/Git.ts`: `Git<C>` and `CreateGitInput` (`projectRoot`, `workspacePath`, `workBranch`), exported from `types/index.ts`.
  - `packages/core/src/helpers/followupCommitMarker/{main,index}.ts`: the real `LUMP_FOLLOWUP_COMMIT_PREFIX` plus throwing `formatFollowupCommitMessage` / `parseFollowupCommitContexts`, exported from `helpers/index.ts`.
- Core tests:
  - `followupCommitMarker/unit.test.ts`: covers format (single-line, trailing whitespace, body kept verbatim, never `LUMP: `, round-trip) and parse (no marker, ignores `LUMP: `, end-bounded, prefix-sharing lump names, regex escaping, several markers after a squash).
  - `types/Git.types.test.ts`: live, and already passes. Checks that `Git` = `Git<never>`, that `Git<FollowupContextShape>` extends `Git`, and the method shapes.
  - `usages/runLump/git.unit.test.ts`: covers the unlocked fallback (methods exposed, clean vs dirty commit, empty message, push validation and own-work-branch refusal, fetch). Also covers `commit` + `push({ to: 'feature/umbrella' })` with `push: false`, which keeps the commit on the remote branch, resets the work branch and leaves the context `toDo`. Another case checks that `createGit` receives `{ projectRoot, workspacePath, workBranch }`.
- CLI:
  - `packages/apps/cli/src/utils/createCliGit/{main,index}.ts`: `CreateCliGitInput<C>` as specified and a throwing `createCliGit`, exported from `utils/index.ts`.
  - `createCliGit/testing/testHelpers.ts`: a bare-origin fixture with a second clone, a warning-capturing logger, a lock context with `waitTimeoutMs: 500`, and the `holdGitLock` / `gitLockIsFree` probes.
  - `workflowRole.integration.test.ts`: covers fetch (mirror refs, `refs` filter, `[]` no-op, error), commit (clean, `add -A` with untracked and deleted files, verbatim message, empty message, runs under the lock), and push (to `origin/<to>`, missing `to`, invalid name, own work branch, non-fast-forward with and without `force`, runs under the lock).
  - `followupRole.integration.test.ts`: covers default `to`, the `requires "to"` error, invalid name, the local-then-remote closure order with both checks outside the lock, and no resurrection of a deleted remote branch. Also: local closed skips the remote check, another branch skips both checks, pushing the own branch is allowed, force, the commit suffix, verbatim commit without context, the zero-network `isClosedLocal` check before the lock, the closed-commit rejection, and fetch.
  - `sharedMode.integration.test.ts` (both roles): fetch updates tracking refs only. Commit and push warn with the specified messages and return without touching the checkout or `origin`.
  - `followupMarkerIsolation.integration.test.ts`: checks that `getContextStatuses` and `countOpenLumpBranches` do not change after followup commits on a feature branch, on `main`, and against an open lump branch.
  - `jsConfigToRunLumpInput/testing/createGit.unit.test.ts`: `createGit` wiring in dedicated and shared modes.
  - `src/types/Git.types.test.ts`: in-memory `ts.createProgram` probes for `WorkflowInput.git` being `Git<never>` in core, cli-types and `lumpcode`; kit-helper assignability; `RunLumpInput.createGit` optional; `LumpJsConfig` omitting it.

Results: core had 384 passing and 23 skipped tests. The touched CLI folders had 109 passing and 47 skipped. `npm run lint` and CLI `tsc` were clean once core was rebuilt. With the skips removed, every new case failed on the stubs, never on the fixtures.

### impl stage

Working-tree change; the marker commit does not exist yet.

- Core (`@lumpcode/core`):
  - `helpers/followupCommitMarker/main.ts`: `formatFollowupCommitMessage` trims line 1's trailing whitespace, appends ` - LUMP followup: <lump> - <ctx>`, and keeps body lines verbatim. `parseFollowupCommitContexts` uses the same regex-escaped, end-bounded match as the CLI's `contextNamesAfterLumpPrefix`.
  - `helpers/createUnlockedGit/{main,index}.ts` (new, exported from `helpers/index.ts`): `createUnlockedGit(CreateGitInput)` is the unlocked fallback. The file also holds the shared building blocks that `createCliGit` reuses: `assertGitCommitMessage`, `assertGitPushBranch`, `resolveWorkflowPushTarget` (with the own-work-branch message), `gitFetchArgs`, `gitPushArgs`, `runGit` / `runGitOrThrow` (`execFile` with `GIT_TERMINAL_PROMPT=0`), and `addAllAndCommit` (`add -A`, `diff --cached --quiet`, `commit`).
  - `types/Workflow.ts`: `WorkflowInput.git: Git<never>`. `usages/runLump/main.ts`: `RunLumpInput.createGit?`, threaded through `helpers/runContextList/main.ts` (it passes `workBranch: branchName`) into `helpers/runContextList/contextWorkflow.ts`, which defaults to `createUnlockedGit`.
- CLI (`@lumpcode/cli`):
  - `utils/createCliGit/main.ts`: `fetch` goes through `refreshRemoteTrackingRefs` when a `gitLock` is set (a plain unlocked fetch otherwise). `commit` and `push` run under `withGitCommonDirLock` (with `gitCwd` set to the workspace), and `push` uses the `DEFAULT_GIT_NETWORK_TIMEOUT_MS` timeout. In the followup role, `isClosedLocal` runs before the lock on `commit`; on `push` to `pushedBranch`, `isClosedLocal` and then `isClosedRemote` run before the lock. Shared mode warns and no-ops `commit` / `push`.
  - `utils/jsConfigToRunLumpInput/main.ts`: `createGit` builds `createCliGit({ ...gitInput, gitLock, lumpName, mode, logger, role: 'workflow' })`. `types/LumpJsConfig.ts` omits `createGit`. `cli-types/src/types.ts` re-exports `Git`.
  - `DOCS/author/workflows.md`: a `git` row in the input table and a new "Commit and push to another branch" section (methods, the own-branch refusal, `push: false` interaction, shared-mode behavior, what stays in `shell`).
- Tests: removed every `.skip` and `// git-input: unskip` comment in the eight testImpl files.

Results: core has 398 passing tests and 9 skips that predate this ticket. The CLI has 1805 passing tests (its 28 skips also predate it). Recipes has 157 passing and the website link checks 36 passing. `npm run lint`, `npm run build` and `npm run check-types` are clean.

## Gap

- testImpl gaps closed: `workflows.md` docs, the cli-types `Git` re-export, `WorkflowInput.git` and `RunLumpInput.createGit` all landed. The tests' local `WithGit` / `WithCreateGit` casts were left in place; they still compile but are now redundant.
- The public surface of `@lumpcode/core` grew beyond the spec. Besides `createUnlockedGit`, it exports the validators, arg builders and `runGit` / `addAllAndCommit` listed above. They are exported so that `createCliGit` shares validation, error messages and git commands with the fallback, rather than duplicating them.
- Not specified, decided here:
  - Without `gitLock`, `createCliGit.fetch` falls back to a plain `git fetch` with the network timeout.
  - A followup `commit` that is given a `context` but no `resolveContextName` throws.
  - `push` holds `gitCommonDirLock` during the network push, as the method table asks. This is the one exception to the no-network-under-lock goal.
- Edited two existing tests (beyond unskipping) because they could not pass as written:
  - `helpers/runContextList/testing/general.unit.test.ts` pins the exact `WorkflowInput` keys; `git` was added to that list.
  - `followupRole.integration.test.ts` › "does not recreate a deleted remote branch": see Adjustments.

## Adjustments

- The followup "deleted remote branch" test expected `calls` to equal `['remote']`. But the default `isClosedLocal` from `followupGit()` also records into `calls`, on `commit` and again on `push`, so that list was unreachable. The test now resets `calls` after the commit and expects `['local:lockFree=true', 'remote']`, which matches its sibling ordering test. The behavior under test is unchanged: the push is refused and the remote branch is not recreated.
- From testImpl: the core fallback `fetch` test first passed without the impl, because `runLump` already refreshes tracking refs. It now also asserts that the workflow succeeded and that `fetch` resolved.

## Review

### Problems found

- **`runGit` exported from `@lumpcode/core`** (implementation error). It is used only inside `createUnlockedGit` and `createCliGit` never imports it. It also shares its name with about eight local `runGit` helpers in the CLI that have different signatures. Fix: it is no longer exported. No behavior changed, so no test was added.
- **Docs said the refused branch is "the run's own `lump/…` branch"** (implementation error). A custom `branchFn` can return any name, and the code refuses whatever `workBranch` is. Fix: `workflows.md` now says "the run's own work branch".

### Left as is, noted

- **The followup push race** (spec gap). `isClosedRemote` runs before the git lock is acquired. If the remote branch is merged and deleted while `push` waits for the lock (another run holds it), a non-force `git push` recreates it. The spec accepts this ("right before acquiring the lock"). Closing the window would take a `--force-with-lease=<to>:<sha seen by the check>`, and a boolean `isClosedRemote` cannot provide that sha. This is a candidate for `followup-api`.
- **Abort** (spec silent). `git.*` ignores `WorkflowInput.signal`, while `shell` and `agent` throw `abortError` once it fires. An in-flight `git.push` keeps the git lock until git exits or the 10-minute timeout fires. Because core awaits the workflow, nothing runs after core moves on. A workflow that catches an abort and then calls `git.push` will still push.
- **kill -9 during `git.commit`** can leave the worktree's `index.lock` behind. `gitCommonDirLock` recovers through PID liveness. The same risk already exists for core's own marker commit.
- **The core public surface is still wider than the spec.** It exports `assertGitCommitMessage`, `assertGitPushBranch`, `resolveWorkflowPushTarget`, `gitFetchArgs`, `gitPushArgs`, `runGitOrThrow` and `addAllAndCommit` so the CLI shares the fallback's rules and messages. I tried making `createCliGit` a wrapper around `createUnlockedGit`. That would remove most of these exports, but it does not fit cleanly: `CreateGitInput.workBranch` is required, and the followup role has no work branch to refuse. Also, the empty-message check must run before the followup suffix is added, so the CLI would keep a validator either way.
- **Timeouts are untested.** No test covers `push`'s `DEFAULT_GIT_NETWORK_TIMEOUT_MS`, because the constant cannot be injected. On timeout, `execFile` kills git with SIGTERM and destroys its pipes, so the lock is released. The error does not say "timed out".

### Checked and sound

- Lock ordering: `commit` and `push` hold only `gitCommonDirLock`, with nothing nested inside it. `fetch` goes through `refreshRemoteTrackingRefs`, which takes the lock only for the ref transaction (`createCliGit/main.ts`).
- Followup ordering: `isClosedLocal` runs on `commit`; on `push` to `pushedBranch`, `isClosedLocal` and then `isClosedRemote` run, all before the lock. Tests check that the lock is free during these calls.
- Validation happens before the lock: the empty message (checked before the suffix is added, so a blank message cannot pass because of the suffix), the branch name, and the own-work-branch refusal.
- `push: false`: `gitDiscardFn` resets to `headBeforeContext`, which drops the `git.commit` while the other branch keeps what was pushed. The `runLump` test in `git.unit.test.ts` covers this.
- Core's marker commit uses `--allow-empty`, so a workflow that commits everything with `git.commit` and returns `push: true` still gets its `LUMP:` marker.
- Shared mode: `commit` and `push` warn and return before validating or taking the lock. `fetch` only updates tracking refs.
- Every executor path (`runExecutor`, `runLumpFromJsConfig`) passes a `gitLock`, so the CLI's unlocked branches never run in production.
- No raw `git commit`, `git push` or `git fetch` remains in recipes or `.lumpcode/templates`.
- Marker helpers: the suffix never contains `LUMP: `, the parse is regex-escaped and end-bounded, and the isolation tests cover status and `countOpenLumpBranches`.
- Types: `Git<FollowupContextShape>` is assignable to `Git`, `createGit` is omitted from `LumpJsConfig`, and cli-types re-exports `Git`.
