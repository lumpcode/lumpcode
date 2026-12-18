# Learnings

## Expected

`desc.yml` and `requirements.md`: a `push: false` context gets `outcome: 'notPushed'`, no commit, and an injected `gitDiscardFn` (core default `git reset --hard && git clean -fd`; the worker's under the git lock; a no-op in shared mode); the other contexts of the branch still commit and push; a branch where every context returns `push: false` pushes nothing, core succeeds and the LumpExecution ends `nothingToDo` (message: the joined messages, else `every context returned push: false`); a discard failure stops the branch with `gitDiscardFailed`; the shared review prompt lists `Contexts run:`; `openPrPostTeardown` titles the PR with the pushed contexts and adds a `### Not pushed (still toDo)` section. `workflowNotPushed` goes away.

impl stage (`expect.yml`): 15 production files in core, CLI and recipes (new `GitDiscardFn` type, `defaultGitDiscardFn`, `runContextList`, `makeGatedGitFns`, `makeSharedNoopGitFns`, `runExecutor`, `promptSharedRunReview`, `run`, `openPrPostTeardown`, core README), about +150 / -30 lines; unskip every test of the testImpl stage.

testImpl stage (`expect-test.yml`): skipped tests first, on real git repos under `os.tmpdir()`, in 11 listed files (core, CLI, recipes kit), with rewritten `workflowNotPushed` tests.

## Landed

### impl stage

No marker commit yet; these are working-tree changes, +113 / -26 in 15 production files, close to the `expect.yml` estimates. Every `push-per-context: unskip` test is unskipped (only `.skip` removed in the 10 test files). Core 342 passed, recipes 157 passed, CLI 1615 passed. `npm run check-types` passes.

- `packages/core/src/types/GitDiscardFn.ts` (new, +19), exported from `types/index.ts`. `RunLumpFailureReason`: `workflowNotPushed` is replaced by `gitDiscardFailed`.
- `packages/core/src/usages/runLump/defaultInjectedFns.ts` (+6): `defaultGitDiscardFn` returns `success('git reset --hard && git clean -fd')`. It is exported from `usages/runLump/index.ts`. `main.ts` (+6 / -2): `RunLumpInput.gitDiscardFn?` defaults to it and is passed to `runContextList`.
- `packages/core/src/helpers/runContextList/main.ts` (+27 / -11): `push: false` is no longer a `contextFailure`. A `notPushed` context runs `gitDiscardFn` through `runGitResultHook` where the commit would run. A failure there sets `gitDiscardFailed` with the message `Failed to discard the changes of context <name>: …` and breaks the loop. `gitPushFn` runs only when nothing failed and at least one result is `pushed`. `RunContextListParams.gitDiscardFn` is optional and defaults to `defaultGitDiscardFn`, because the test helper `contextListParams` does not set it.
- `packages/core/README.md` (+2 / -1): reason list, plus one sentence on per-context discard.
- `packages/apps/cli/src/utils/makeGatedGitFns/main.ts` (+26 / -2): `gitDiscardFn` runs `git reset --hard` then `git clean -fd` under `withGitCommonDirLock`. It returns `success(undefined)` or `failure(msg)`.
- `packages/apps/cli/src/utils/jsConfigToRunLumpInput/main.ts` (+4 / -2): shared no-op `gitDiscardFn`. `types/LumpJsConfig.ts` (+1) omits `gitDiscardFn`. `types/LumpExecution.ts` (+1) gets a doc comment on `nothingToDo`.
- `packages/apps/cli/src/utils/runExecutor/main.ts` (+2 / -1): a run with no pushed context now ends `nothingToDo` with the joined messages, or `every context returned push: false`.
- `packages/apps/cli/src/utils/promptSharedRunReview/main.ts` (+23 / -4): prints `Contexts run:` and the context lines before the porcelain header. `commands/run/main.ts` (+1) passes `runSuccess.result.contextResults ?? []`.
- `packages/recipes/src/kit/openPrPostTeardown/main.ts` (+11 / -2): the title names the pushed contexts. The body gets a section for each `pushed` / `notPushed` message, then `### Not pushed (still toDo)`.

### testImpl stage

No commit yet (the stage's marker commit does not exist). New tests are `it.skip` / `describe.skip` with a `push-per-context: unskip in the impl stage.` comment.

- `packages/core/src/helpers/runContextList/testing/pushPerContext.integration.test.ts` (new, +160): `runLump` with core's default add+commit and discard on a real repo and bare remote. Cases: b `push: false` after a tracked edit, an untracked file and an ignored file (a and c committed and pushed once, b's edits gone for c, ignored file kept, outcomes pushed / notPushed / pushed); every context `push: false` (success, no commit, no push); b throws (`workflowThrew`, c never runs); `gitDiscardFn: failure('x')` (`gitDiscardFailed`, message names b).
- `packages/core/src/helpers/runContextList/testing/teardownOnFailure.unit.test.ts` (+38 / -7): old N1 (`workflowNotPushed`) deleted; skipped N1 (events `workflow`, `gitDiscard`, `teardownWorkspaceFn`, success) and N2 (discard failure, teardown still runs, `gitDiscardFailed`).
- `packages/core/src/helpers/runContextList/testing/testHelpers.ts` (+6): `stubGitDiscard`; `recordingGitFns` also records `gitDiscard`.
- `packages/core/src/usages/runLump/workflow.unit.test.ts` (+24 / -6): `does not commit or push when push is false` replaced by a skipped success case (one discard, no add+commit, no push, context `toDo`) and a skipped two-context case (first `push: false`, second committed and pushed).
- `packages/apps/cli/src/utils/makeGatedGitFns/unit.test.ts` (+65): skipped `gitDiscardFn` suite: resets a tracked edit, removes an untracked file and directory, keeps an ignored file, `success(undefined)`; with the git lock held it fails and leaves the tree alone; outside a repo it returns failure.
- `packages/apps/cli/src/utils/jsConfigToRunLumpInput/testing/general.unit.test.ts` (+34): skipped: `gitDiscardFn` present with `gitLock`, absent without; shared mode's discard returns `success(undefined)` and leaves a dirty tree dirty.
- `packages/apps/cli/src/utils/runExecutor/integration.test.ts` (+76): skipped `push per context` suite: a, b, c with b `push: false` ('not ready', b.txt, an untracked dir, an ignored file) ends `pushed` with a.txt and c.txt, without b.txt, markers for a and c only, c saw the ignored file; every context `push: false` ends `nothingToDo` with `x; y` and no lump branch; without messages `every context returned push: false`.
- `packages/apps/cli/src/utils/runLumpFromLumpName/workflow.integration.test.ts` (+63): skipped shared-mode case: three contexts run, b's file still in the tree, outcomes pushed / notPushed / pushed, HEAD and remote refs unchanged.
- `packages/apps/cli/src/utils/promptSharedRunReview/unit.test.ts` (+46 / -1): skipped case for `Contexts run:` then `  a`, `  b: not ready`, `  c` (empty message), a multi-line message on one line, before the porcelain header; the live `--json` / non-TTY case now passes `contextResults` and asserts nothing is printed.
- `packages/apps/cli/src/commands/run/unit.test.ts` (+32): skipped: the prompt receives the run's `contextResults` and `[c]` commits both markers, the `notPushed` one included; dedicated `nothingToDo` with message `x; y` exits 0 and prints it.
- `packages/recipes/src/kit/openPrPostTeardown/unit.test.ts` (+89 / -97): three live cases whose title or body changes under the new contract deleted (`keeps today's body…`, `builds the body from pushed contexts…`, `does not draft for a context that was not pushed`); a skipped `push per context` suite covers the new body, the section, the pushed-only title, `LUMP contexts: <pushed names>` and draft.

All of these files are in `expect-test.yml`. Line counts are close to its estimates. The `+` counts are a bit over for `makeGatedGitFns`, `promptSharedRunReview` and `openPrPostTeardown`, and the last one removes more (`-97` vs `-4`) because whole cases were replaced, not edited. `npm run check-types` for core, cli and recipes passes. The touched suites pass, with the new cases skipped. No production code changed.

## Gap

- impl: the CLI docs still describe the old behavior (`DOCS/config/advanced.md` names `workflowNotPushed`; `start/run.md` and `author/workflows.md` say one `push: false` holds back the batch), and so do `.agents/memory/domain/engine-lifecycle.md` and the generated website copies. These are out of this ticket's `expect.yml`; the `docs` sibling ticket's `expect.yml` covers `advanced.md`, `run.md` and `workflows.md`. No code or test references `workflowNotPushed`.
- impl: `promptSharedRunReview`'s `contextResults` is optional (default `[]`), and the `Contexts run:` block is skipped when it is empty. The older live tests call the prompt without the field, so a required field would have meant editing them.

## Adjustments

- Old-contract cases were deleted and replaced by skipped ones, not edited in place, following the testImpl rule in `.agents/memory/code-conventions/testing.md`. That is why the openPrPostTeardown removals exceed the estimate.
- `openPrPostTeardown`: the new tests treat "every context that returned a message" as `pushed` and `notPushed` contexts only (not `failed` / `aborted`), and put the title's pushed names in `contextResults` order. Live cases with empty `contextResults` still expect a title from `contextList`. So the branch-name fallback should apply only when neither gives a name, or those cases must be rewritten at impl.
- impl, `openPrPostTeardown` title: with a non-empty `contextResults`, the label is the `pushed` names. With empty `contextResults`, the label is the `contextList` names. The branch name is the fallback when neither gives a name. This keeps the live cases unchanged.
- The shared review prompt test allows any lines between the context list and the porcelain header. It only checks that the list comes first.

## Review

### Problems found and fixed

- **A `push: false` context's own commit was pushed under the next context's marker** (cause: spec gap; the requirements assume "`HEAD` is the previous context's commit", but decision 11 says "resets the workspace to the previous context's commit"). Both discards reset to the current `HEAD`. A workflow that commits (`shell('git commit …')`, or an agent from a preset that does not deny `git commit`: `codex`, `cursor`, `opencode`) moves `HEAD`, so `git reset --hard` kept b's commit. c then committed on top of it, and the push carried b's edits while b stayed `toDo`, so its work would be redone. Fix: `runContextList` reads `git rev-parse HEAD` in the workspace before each workflow and passes it as `GitDiscardFn` input `headBeforeContext?` (left out when it cannot be read). `defaultGitDiscardFn` and the worker's `makeGatedGitFns` discard both run `git reset --hard <headBeforeContext>` (plain `git reset --hard` without it). The core README is updated. Tests that fail without the fix: `pushPerContext.integration.test.ts` › `drops a commit b made itself` and `makeGatedGitFns/unit.test.ts` › `resets to headBeforeContext`.

### Checked and sound

- Abort or timeout around a `push: false` context: the discard runs, then the abort check at the next iteration stops the branch, so nothing is pushed and a's commit stays local. New test: `an abort while b returns push: false stops the branch`.
- kill -9 during the discard or between contexts: nothing has been pushed yet. The branch on the remote is unchanged, and the next LumpExecution starts from a fresh execution worktree.
- Another process: the worker's discard runs under `withGitCommonDirLock`, like add+commit (unit test with the lock held). History and transcript files are under the main worktree's `projectRoot`, not the execution worktree, so `git clean -fd` does not remove them. Env files left after `removeEnvFilesNotIgnored` are ignored and survive (no `-x`).
- Shared mode: the no-op discard (`makeSharedNoopGitFns`) leaves the developer's tree alone, and `[c]` still commits every marker (`run` unit test). Core's added `git rev-parse HEAD` only reads.
- Planner and exit codes: `nothingToDo` is already handled as a finished LumpExecution. `run` exits 0 on it, and `setup` accepts it. No consumer has a backoff keyed on `failed`, so moving from `failed` to `nothingToDo` does not change scheduling.
- Push gate: `gitPushFn` runs only with no failure and at least one `pushed` outcome (core integration tests check the push count and the remote refs).
- `openPrPostTeardown`: the title uses the pushed names, the body has the `pushed` / `notPushed` messages and the `### Not pushed (still toDo)` section, and `draft` is unchanged. Residual: when no context of this run pushed but a remote branch with the same name already exists, it can still open a PR titled with the branch name. Out of scope here; this was already reachable before the change.
- Scope: no code or test references `workflowNotPushed`. The docs and `.agents/memory/domain/engine-lifecycle.md` that still name it belong to the `docs` sibling ticket and `update-memory` (see Gap).
- Tests check behavior on real repos under `os.tmpdir()` (remote refs, file contents, outcomes), not call shapes. Exceptions are the ordering unit tests in `teardownOnFailure`, which check event order on purpose.
- Suites after the fix: core 344 passed, recipes 157, CLI 1616. `npm run check-types` passes.
