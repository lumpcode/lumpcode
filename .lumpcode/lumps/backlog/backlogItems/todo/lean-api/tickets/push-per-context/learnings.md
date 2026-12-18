# Learnings

## Expected

`desc.yml` and `requirements.md`: a `push: false` context gets `outcome: 'notPushed'`, no commit, and an injected `gitDiscardFn` (core default `git reset --hard && git clean -fd`; the worker's under the git lock; a no-op in shared mode); the other contexts of the branch still commit and push; a branch where every context returns `push: false` pushes nothing, core succeeds and the LumpExecution ends `nothingToDo` (message: the joined messages, else `every context returned push: false`); a discard failure stops the branch with `gitDiscardFailed`; the shared review prompt lists `Contexts run:`; `openPrPostTeardown` titles the PR with the pushed contexts and adds a `### Not pushed (still toDo)` section. `workflowNotPushed` goes away.

testImpl stage (`expect-test.yml`): skipped tests first, on real git repos under `os.tmpdir()`, in 11 listed files (core, CLI, recipes kit), with rewritten `workflowNotPushed` tests.

## Landed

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

## Adjustments

- Old-contract cases were deleted and replaced by skipped ones, not edited in place, following the testImpl rule in `.agents/memory/code-conventions/testing.md`. That is why the openPrPostTeardown removals exceed the estimate.
- `openPrPostTeardown`: the new tests treat "every context that returned a message" as `pushed` and `notPushed` contexts only (not `failed` / `aborted`), and put the title's pushed names in `contextResults` order. Live cases with empty `contextResults` still expect a title from `contextList`. So the branch-name fallback should apply only when neither gives a name, or those cases must be rewritten at impl.
- The shared review prompt test allows any lines between the context list and the porcelain header. It only checks that the list comes first.
