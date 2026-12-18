# Requirements: Push per context

| Field | Value |
| --- | --- |
| **Backlog** | `push-per-context` · priority **30** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `agent-config` (the chain: `removed-fields` removed `skipCommitAndPush`, `remove-lifecycle-hooks` removed `setupFn` / `teardownFn` / `contextRunState` from `runContextList`) |
| **Packages** | `@lumpcode/core` (`runContextList`, a new injected `gitDiscardFn`), `@lumpcode/cli` (`makeGatedGitFns`, `makeSharedNoopGitFns`, `runExecutor`, the shared review prompt), `@lumpcode/recipes` (`openPrPostTeardown`) |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket and summarizes the decision it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Today `runContextList` commits each context (`gitAddCommitFn`) and pushes once at the end (`gitPushFn`). A context that returns `push: false` stops the branch (`workflowNotPushed`): the contexts after it never run and the ones before it are never pushed. With several contexts per branch, one undecided context costs the whole batch. A batch that pushes nothing ends `failed`.

## Goals

Implement parent decision [11](../../requirements.md#key-decisions). `push` defaults to `true` (unchanged, `normalizeWorkflowResult`).

1. **Core keeps going on `push: false`.** The context gets `outcome: 'notPushed'`, no commit, and core calls the new injected `gitDiscardFn` where the commit would run; the next context then starts. A throw or an abort still stops the branch.
2. **`GitDiscardFn`** (`packages/core/src/types/GitDiscardFn.ts`, the `GitAddCommitFn` input and result contract without `commitMessage`). Core owns the type and the default (`defaultGitDiscardFn`: `git reset --hard && git clean -fd`, no `-x`). A discard failure stops the branch with reason `gitDiscardFailed`, no push: the next context would otherwise commit the discarded changes.
3. **The worker's discard is the CLI's.** `makeGatedGitFns` (`packages/apps/cli/src/utils/makeGatedGitFns/`) returns `gitDiscardFn`: `git reset --hard`, then `git clean -fd`, in the workspace, under `withGitCommonDirLock` like add and commit. `HEAD` is the previous context's commit (the branch start for the first). Ignored files (`envFiles`, `node_modules`, what `once` built) survive.
4. **Push only what was committed.** `gitPushFn` runs when at least one context has `outcome: 'pushed'`. When every context returns `push: false`, core returns success with no push.
5. **Pushing nothing is not a failure.** `runExecutor` ends that LumpExecution `nothingToDo` (today `failed`), with `message` the contexts' non-empty messages joined by `; `, else `every context returned push: false`. `nothingToDo` is the existing outcome for "ran without error, nothing to publish": `run` and `setup` already exit 0 on it, the planner treats it like any finished LumpExecution, and the contexts stay `toDo` because they have no marker. No new status, so no change to `LumpExecutionResult` consumers.
6. **Shared mode never resets.** `makeSharedNoopGitFns` (`jsConfigToRunLumpInput`) returns a no-op `gitDiscardFn`, so every context of the batch runs on the developer's tree.
7. **Shared review lists the contexts.** `promptSharedRunReview` takes `contextResults` and, before the porcelain header, prints `Contexts run:` then one line per context in run order: `  <name>`, then `: <message>` when the workflow returned a non-empty message (line breaks become spaces). The `[c]` / `[e]` menu and `commitSharedRunReview` are unchanged: `[c]` commits every context's marker, whatever its `push`. `run` passes `runSuccess.result.contextResults`.
8. **`openPrPostTeardown`.** The default title names the contexts with `outcome: 'pushed'` (fallback: the branch name). The default body has one `### <name>` section with the message for every context that returned a non-empty message, pushed or not, in run order, then, when a context was not pushed, `### Not pushed (still toDo)` with one `- <name>` line per `notPushed` context. With neither, it stays `LUMP contexts: <pushed names>`. `draft` is unchanged (a pushed context with `succeeded: false`).

## What it removes

`'workflowNotPushed'` from `RunLumpFailureReason` (`'gitDiscardFailed'` is added) and its line in `packages/core/README.md`; `runExecutor`'s `nothing was pushed` failure. `ContextResultOutcome` keeps `'notPushed'`.

## Testing strategy

Integration tests on real git repos under `os.tmpdir()`: core with its default git functions, the executor on a worktree with a bare remote, the shared run through `runLumpFromLumpName`. Unit tests for `makeGatedGitFns`, `promptSharedRunReview`, `openPrPostTeardown` and the `run` wiring. The existing `workflowNotPushed` tests are rewritten.

## Acceptance criteria

- On a worker, a branch of three contexts where the second returns `push: false` (after editing a tracked file, adding an untracked one and writing an ignored one) pushes the first and the third with their markers; the second has no marker and stays `toDo`; its edits are absent from the branch; the ignored file is still in the worktree when the third context runs; the LumpExecution ends `pushed` (integration test).
- On a worker, a branch where every context returns `push: false` pushes nothing and ends `nothingToDo` with the contexts' messages; `lumpcode run` exits 0; every context stays `toDo` (integration test).
- A throw in the second context still stops the branch: the third never runs, nothing is pushed.
- In shared mode, the same three-context lump runs all three, the second context's changes stay in the tree, and the prompt lists `a`, `b: <message>`, `c` before the menu.
- `openPrPostTeardown`'s default title names the pushed contexts only; its body shows every context's message and ends with `### Not pushed (still toDo)` listing the second context.
- No code or test references `workflowNotPushed`.
