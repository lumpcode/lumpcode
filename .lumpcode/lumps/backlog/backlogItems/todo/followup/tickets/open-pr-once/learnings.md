# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`; depends on `followup-api`) and `requirements.md` ask for two `@lumpcode/recipes` kit helpers, exported from the kit and from `lumpcode`:

- `openPr`: resumable for `(head, base)`, returns `{ id, url, created }`, throws on any `gh` failure so `once()` retries, and uses the same default title, body, and draft rules as `openPrPostTeardown`.
- `listenPrComments`: polls GitHub review comments that have a `commitSha`, without overlapping polls. It records handled ids in `state` after the handler resolves, retries handlers that throw, and stops on `branch.isClosed()`, `onClose`, or `stop()`.

The testing strategy asks for:

- a type test for a `claude-code` preset lump
- fake-`gh` integration tests for both helpers
- an E2E loop: `once(openPr)` → comment → `contexts.ofCommit` → followup commit and push

There is no `testPlan.md` or `expect.yml` for this ticket or its parent. This stage writes skipped tests only.

## Landed

The marker commit does not exist yet, so this lists the working tree. Everything is in `packages/recipes/src/kit/`:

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

## Gap

- The E2E test lives in `packages/recipes`, not in the CLI followup host. In the test, `contexts.ofCommit`, `git.commit`/`git.push`, `once`, and `state` are minimal versions built on the core marker helpers. They are not the CLI's `createFollowupInput`, so the test does not exercise the real host. Running it through `followupHostProject` would need lump configs that import `@lumpcode/recipes`, and the CLI package does not depend on recipes.
- The tests do not fix how `openPr` finds `{ id, url }` after create (parse the URL or call `gh pr view`), or whether `listenPrComments` passes `--slurp` or parses concatenated pages. The fake supports all of these. They do require `--paginate` and the literal `repos/{owner}/{repo}/pulls/<prId>/comments` endpoint.
- The default `pollIntervalMs` of `60_000` and "first poll on next tick" are tested only indirectly: a `stop()` before the first tick means no poll.
