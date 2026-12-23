# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`; depends on `followup-api`) and `requirements.md` ask for two `@lumpcode/recipes` kit helpers, exported from the kit and from `lumpcode`:

- `openPr`: resumable for `(head, base)`, returns `{ id, url, created }`, throws on any `gh` failure so `once()` retries, and uses the same default title, body, and draft rules as `openPrPostTeardown`.
- `listenPrComments`: polls GitHub review comments that have a `commitSha`, without overlapping polls. It records handled ids in `state` after the handler resolves, retries handlers that throw, and stops on `branch.isClosed()`, `onClose`, or `stop()`.

The testing strategy asks for:

- a type test for a `claude-code` preset lump
- fake-`gh` integration tests for both helpers
- an E2E loop: `once(openPr)` → comment → `contexts.ofCommit` → followup commit and push

There is no `testPlan.md` or `expect.yml` for this ticket or its parent, so there are no line estimates to compare against. The `testImpl` stage writes skipped tests; the `impl` stage unskips them and makes them pass.

## Landed

### testImpl

Landed as `LUMP: backlog - followup-open-pr-once_testImpl` (merged in PR #612). Everything is in `packages/recipes/src/kit/`:

- `testing/fakeGh.ts` (new): a `gh` shim written to `os.tmpdir()` and put first on `PATH`. It simulates `pr list`, `pr create`, `pr view`, and `api .../pulls/<n>/comments` against a JSON state file. `--paginate` prints concatenated pages, `--slurp` prints an array of pages. It can inject failures and raw stdout, and logs each call's args and cwd. `cleanup()` retries `rm` because a poll may still be running.
- `openPr/integration.test.ts` (13 tests, `describePosix.skip`). It covers:
  - an existing open PR returns `created: false` and `gh pr create` never runs
  - a closed PR is ignored
  - the default title, body, and cwd
  - the `Not pushed (still toDo)` section, and no draft for notPushed failures
  - `--draft` rules, including `draftOnFailure: false`
  - branch-name fallback and `lumpName` override
  - `title` and `body` overrides
  - crash-resume (one create, second call returns `created: false`)
  - a throw on a non-zero list or create, and on invalid JSON
- `listenPrComments/integration.test.ts` (12 tests, `describePosix.skip`). It covers:
  - chronological delivery, and field mapping with `original_commit_id` and `original_line` fallbacks
  - comments with no sha are skipped
  - multi-page `--paginate` output
  - the handled id is written only after the handler resolves, under the default key or a custom `stateKey`
  - restart dedup
  - a throwing handler is retried
  - a transient `gh api` failure is logged and retried
  - polls do not overlap
  - stop on `isClosed`, including mid-cycle and already closed; stop on `onClose` and `stop()`
- `prFollowupLoop.integration.test.ts` (1 test, `describePosix.skip`): the E2E loop over a real bare remote and clone in tmpdir, with fake `gh`.
- `prKit.types.test.ts` (2 tests, `describe.skip`): compiles at run time, like `cli/src/types/Followup.types.test.ts`. It checks:
  - the exports and their types are the same in `@lumpcode/recipes` and `lumpcode`
  - `openPr`, `once`, and `listenPrComments` compile inside a `claude-code` preset `followup`
- `openPr/main.ts` and `index.ts`, `listenPrComments/main.ts` and `index.ts`: stubs. They hold the exact types from the requirements, and the functions throw `not implemented`. `src/kit/index.ts` does not export them yet.

`openPrPostTeardown`, `.lumpcode/templates/main.ts`, `@lumpcode/cli`, and `@lumpcode/core` are untouched. `check-types`, `lint`, and the recipes tests pass (157 passed, 28 skipped). To check the harness, the tests were run once with every skip removed against a throwaway implementation: 48/48 passed, stable over 3 runs. The stubs and skips were then restored.

### impl

The marker commit does not exist yet, so this lists the working tree (all in `packages/recipes/src/kit/`, +148/−15 on tracked files plus two new files):

- `openPr/github.ts` (new, 64 lines): `runGh` runs `gh` through `execBinary` in `cwd` and throws with stderr on a non-zero exit. `openGithubPrOnce` runs `gh pr list --head --base --state open --json number,url` and returns the first PR with `created: false`. Otherwise it runs `gh pr create [--draft] --base --head --title --body`, reads the number from the printed URL, and falls back to `gh pr view <head> --json number,url`. It throws on invalid JSON or a missing number or url.
- `openPr/main.ts`: `openPr` builds the same defaults as `openPrPostTeardown`. The label is the pushed context names, or `branch.name` when none were pushed. The title is `getGitCommitMessage` when the lump name comes from the input or the `lump/<lumpName>/` branch, else `LUMP: <label>`. The body has a section for every context with a message, then the `Not pushed (still toDo)` list. Draft is set only when a pushed context failed. The provider switch is exhaustive.
- `listenPrComments/github.ts` (new, 70 lines): runs `gh api --paginate repos/{owner}/{repo}/pulls/<prId>/comments` without `--slurp`. A small depth and string-aware splitter parses the concatenated page arrays. Entries map with the `original_commit_id` / `original_line` fallbacks, and entries with no sha are dropped.
- `listenPrComments/main.ts`: `listenPrComments` schedules the first cycle with `setTimeout(0)` and the next `pollIntervalMs` (default `60_000`) after the cycle ends. It checks `stopped || branch.isClosed()` before each poll and before each comment. Each cycle reads the handled ids from `state`, sorts by `createdAt` then numeric `id`, and writes the id after the handler resolves. Errors from the handler, the poll, or `isClosed` go to `log`. It registers `onClose(stop)`.
- `index.ts`: exports `openPr`, `OpenPrContext`, `OpenPrInput`, `OpenPrResult`, `listenPrComments`, `ListenPrCommentsInput`, `PrCommentsListener`, `PrReviewComment`. `lumpcode` picks them up through `export * from '@lumpcode/recipes'`, so `cli-meta` needed no change.
- The four test files only had their `.skip` and the "unskip in the impl stage" comments removed.

`openPrPostTeardown`, `.lumpcode/templates/main.ts`, `@lumpcode/cli`, `@lumpcode/core`, and `cli-meta` are untouched. `npm run check-types` and `npm run lint` pass. The recipes tests pass (185 passed, 9 skipped), and the 46 PR-kit tests passed in two more runs. The 9 skips are `listFollowups/unit.test.ts`, which belongs to the `followup-commands` ticket.

## Gap

- `requirements.md` lists `packages/apps/cli-meta` as a package. No edit was needed there because it already re-exports all of recipes.
- The E2E test lives in `packages/recipes`, not in the CLI followup host. In the test, `contexts.ofCommit`, `git.commit`/`git.push`, `once`, and `state` are minimal versions built on the core marker helpers. They are not the CLI's `createFollowupInput`, so the test does not exercise the real host. Running it through `followupHostProject` would need lump configs that import `@lumpcode/recipes`, and the CLI package does not depend on recipes.
- The tests do not fix how `openPr` finds `{ id, url }` after create, or how `listenPrComments` reads pages. The impl parses the URL that `gh pr create` prints. It parses concatenated pages instead of passing `--slurp`, so it also works on `gh` versions that predate `--slurp` (see Review).
- The default `pollIntervalMs` of `60_000` and "first poll on next tick" are tested only indirectly: a `stop()` before the first tick means no poll.

## Review

### Problems found

- **`gh pr view <head>` fallback could return the wrong PR** (implementation error, allowed by an ambiguous spec). The spec allowed "parsing the output URL or querying `gh pr view <branch.name>`". When `gh pr create` printed no URL, `openGithubPrOnce` called `gh pr view <head>`. That command resolves a PR by branch name in any state, so an older closed PR for the same head could come back as `{ id: <old>, created: true }`. `once()` would then store the closed PR for good. Fix: `openPr/github.ts` now throws `gh pr create printed no PR url`. `once()` stores nothing, and the retry finds the new PR through `gh pr list --state open`, the same path as crash-resume. This deletes a branch that had no test. New test in `openPr/integration.test.ts`: "throws when gh pr create prints no PR url, and the retry returns the PR through gh pr list". On the old code it fails: the call resolved to closed PR #7.
- **The page splitter's edge cases had no tests** (gap in test coverage). New `listenPrComments/unit.test.ts` covers `parseConcatenatedJson`: one merged array and back-to-back pages, `][`, braces and escaped quotes inside strings, text outside a JSON value, and truncated output. Keeping the splitter instead of `--slurp` is correct, even though the spec says "slurping": `--slurp` needs `gh` 2.48 or later, and this machine has `gh` 2.45.0.

### Checked and sound

- Crash and kill -9 in `openPr`: when the host dies after `gh pr create` and before `once` persists, the relaunch finds the PR through `gh pr list --head --base --state open` (`openPr/github.ts`). Tested by the crash-resume test. When two callers race, GitHub rejects the second create, which throws, and the retry finds the open PR.
- Crash in `listenPrComments` after the handler resolves and before `state.set` (`listenPrComments/main.ts`, `handleNewComments`): the comment is delivered again after a restart, so delivery is at-least-once. The spec chose this ("persist after handler resolves"). A handler that pushes a followup commit can push it twice. This is documented here and not changed.
- Polls do not overlap: the next `setTimeout` is set only at the end of `cycle`, after every handler has run. Tested with a slow handler.
- Stopping: `stopped || isClosed()` is checked before each poll and each comment, `onClose(stop)` is registered, and `stop()` clears the timer. Each of these has a test (already closed, closed mid-cycle, `onClose`, `stop()` before the first tick). A throwing `isClosed` is logged and polling continues.
- Retry and errors: a handler that throws is logged and its id is not recorded. A `gh` poll failure or a `state` read or write failure is logged, and the next cycle retries. Tested for the handler and for `gh`.
- No git-host code outside recipes: `packages/core/src` and `packages/apps/cli/src` run no `gh` and call no git-host API (grep). `openPrPostTeardown`, `.lumpcode/templates/main.ts`, and `cli-meta` are untouched.
- The defaults match `openPrPostTeardown`: the label, the title (including the lump name parsed from the branch), the body with its `Not pushed (still toDo)` section, and the draft rule. Each is tested.
- Exports and types: the same exports come from `@lumpcode/recipes` and `lumpcode`, and the helpers compile in a `claude-code` preset (`prKit.types.test.ts`).
- What could be simpler: the exhaustive provider switches, the duplicated `lumpNameFromBranch` (kept so `openPrPostTeardown` can be deleted cleanly later), and the shared `runGh` are all small. Nothing else could be deleted without losing a guarantee.
- Out of scope: as the Gap section says, the E2E test runs on minimal followup stand-ins, not the CLI host.
- Checks: `npm run check-types` and `npm run lint` pass. The recipes tests pass: 189 passed, 9 skipped (the 9 are the `followup-commands` ticket's skipped tests).
