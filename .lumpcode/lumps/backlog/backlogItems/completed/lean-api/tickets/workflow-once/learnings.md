# Learnings

## Expected
### testImpl stage
`desc.yml` (priority 26, sub-ticket of `lean-api`, depends on `remove-lifecycle-hooks`) and `requirements.md` (parent decisions 9 and 10):
- `once<T>(fn, key = 'default'): Promise<T>` in `WorkflowInput`. The store comes from `createOnce({ logger? })`, a new core helper exported from `@lumpcode/core`. `runContextList` creates one store per call and passes it to `createWorkflowRuntime` (`runtime.once`). Without one, the runtime makes its own.
- Semantics: the first call runs `fn` and the value is reused for the rest of the batch. Concurrent calls share the in-flight promise. If `fn` throws or rejects, nothing is stored, every waiter gets the error, and the next call runs `fn` again. A different `fn.toString()` on a used key returns the stored value and `logger.warn`s once per key: `once: key "<key>" was first used with a different callback; returning its stored value.`
- `postSetupWorkspaceFn` and `postSetupWorkspaceCommand` are removed, with `PostSetupWorkspaceFn`, `PostSetupWorkspaceFnInput.workspaceStrategy` and `WorkspaceStrategy`. Both fields join `REMOVED_IN_0_12` with the replacement `call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree`. `postSetupWorkspaceFn` leaves `MODULE_PATH_FIELDS`. `postTeardownWorkspace*` is unchanged.

`expect-test.yml` lists 19 files: core `createOnce` (+120), `runLump` workflow (+90), runtime, `runContextList` and type tests; CLI `executorProject`, `runExecutor` integration (+55), `validateLumpJsConfigFields` (+25), `composeLumpWorkspaceFns` (-120), `postWorkspaceHooks` (-70), `planLumpFromJsConfig`, `runLumpFromLumpName`, the type test; recipes `openPrPostTeardown` and four `main.unit.test.ts` (`once: createOnce()`); `scripts/repo-template.unit.test.mjs`. There is no `testPlan.md` and this stage does not create one.

### impl stage
`expect.yml` (impl): core `Once` type and `WorkflowInput.once` (+12), `createOnce` (+45, + barrel, + export from `helpers/index.ts`), `createWorkflowRuntime` (+8, optional `once` input, `runtime.once`), `runContextList` (+5, one store per call). CLI: delete `PostSetupWorkspaceFn.ts`, `WorkspaceStrategy.ts` and the `hooks/postSetupWorkspace.js` fixture. Drop `workspaceStrategy` from `PostSetupWorkspaceFnInput`, the two exports from `types/index.ts` and the one from `cli-types`, and the two fields from `LumpJsConfig`. Remove the setup half of `composeLumpWorkspaceFns` (-35/+4) and the postSetup handling in `jsConfigToRunLumpInput` (-18/+1). Add both fields to `REMOVED_IN_0_12`, and take `postSetupWorkspaceFn` out of `MODULE_PATH_FIELDS` (-1/+2). Unskip every testImpl case. The testImpl Gap moved `once: createOnce()` in the four recipe `main.unit.test.ts` files to this stage.

## Landed
### testImpl stage
Working tree only. The marker commit for this stage does not exist yet. Each new case is `it.skip` / `describe.skip`, with a `workflow-once: unskip in the impl stage.` comment.

Core (`packages/core/src/`):
- `helpers/createOnce/unit.test.ts` (new, 161 lines, `describe.skip`): the first call runs `fn` and later calls get the same object; the default key is `'default'`; keys are independent; concurrent calls run `fn` once; sync and async `fn` both work. A sync throw or a rejection stores nothing: every concurrent waiter gets the error and the next call reruns `fn`. A different callback returns the stored value and warns once per key with the exact message. Same source text with another captured value does not warn. No logger, no throw.
- `helpers/createOnce/main.ts` + `index.ts`: a stub that throws `createOnce: not implemented`. It declares the `Once` signature inline. It is not exported from `helpers/index.ts`.
- `helpers/createWorkflowRuntime/unit.test.ts` (+38, `describe.skip('once')` in the first describe): two runtimes sharing one store run `fn` once; without a store, each runtime has its own; the runtime's own store warns through the runtime logger.
- `helpers/runContextList/testing/general.unit.test.ts` (+24/-1): the exact workflow-input key test now expects `once` and is skipped. A new skipped case checks that two contexts get the same `once` value (same identity) and `fn` runs once.
- `usages/runLump/workflow.unit.test.ts` (+138, `describe.skip`), on a real repo with a bare remote: three contexts on one branch run `fn` once and all are `branchPushed`. A second `runLump` call (a new batch) reruns `fn`. A caught throw in context one lets context two rerun `fn`. An uncaught throw gives `workflowThrew`, only context one runs, and it stays `toDo`. A different callback warns through the run logger.
- `types/typedVariables.types.test.ts` (+16): a skipped run-time `semanticErrors` compile. It checks that `once(() => 1)` is `Promise<number>` and `once(async () => 'x', 'k')` is `Promise<string>`, with `@ts-expect-error` on a `fn` that takes an argument and on a numeric key.

CLI (`packages/apps/cli/src/`):
- `testing/executorProject.ts` (+4/-2): `writingLumpConfig` takes `workflowPrelude`, inserted at the start of the workflow body. The workflow destructures `once` and `workspacePath`.
- `utils/runExecutor/integration.test.ts` (+40/-11):
  - The worktree-and-hooks case records worktree list, branch and `workspacePath` in a workflow prelude instead of `postSetupWorkspaceFn`, without `workspaceStrategy`. It stays live (see Gap).
  - New skipped case: a LumpExecution of three contexts whose `once` appends to a file outside the repo. The run is pushed with `a.txt`, `b.txt` and `c.txt`, and the file has one line. Key `server` reused with a different callback writes exactly one `WARN once: key "server" …` line to `worker.log`.
- `utils/validateLumpJsConfigFields/unit.test.ts` (+30, `describe.skip`): these configs fail with the exact removed-fields message and the replacement: `postSetupWorkspaceFn` as a function, `postSetupWorkspaceFn` as a module path, and `postSetupWorkspaceCommand`. Both fields together fail in one line, in list order. `MODULE_PATH_FIELDS` drops `postSetupWorkspaceFn` and keeps `postTeardownWorkspaceFn`.
- `utils/composeLumpWorkspaceFns/unit.test.ts` (+18/-121): the five postSetup cases and the `PostSetupWorkspaceFn` / `atDirectory` imports are removed. "Returns built-in setup unchanged" and every teardown case stay. The teardown bag check is now `toMatchObject` (live). A skipped exact `toEqual` checks that the bag has no `workspaceStrategy`.
- `utils/jsConfigToRunLumpInput/testing/postWorkspaceHooks.unit.test.ts` (+14/-75): the postSetup command, the postSetup function and the setup mutual-exclusion cases are removed. The teardown mutual exclusion stays. A new live pair checks that `postTeardownWorkspaceFn` is composed without `skipPostWorkspaceHooks` and not composed with it.
- `utils/planLumpFromJsConfig/unit.test.ts` (+13/-14): the two postSetup plan cases become "does not invoke postTeardownWorkspaceFn" (live). A skipped case checks that a lump with `postSetupWorkspaceCommand` fails `validate` with the `once` replacement.
- `utils/runLumpFromLumpName/workflow.integration.test.ts` (-6): `postSetupWorkspaceFn` and the `.setup` file assertions are gone.
- `types/typedVariables.types.test.ts` (+19/-11): the postSetup typing case becomes "postTeardownWorkspaceFn carries V". A skipped `semanticErrors` compile puts `@ts-expect-error` on a `LumpJsConfig` with `postSetupWorkspaceFn`, one with `postSetupWorkspaceCommand`, and on `PostSetupWorkspaceFnInput['workspaceStrategy']`.

Elsewhere: `packages/recipes/src/kit/openPrPostTeardown/unit.test.ts` (-1, no `workspaceStrategy`); `scripts/repo-template.unit.test.mjs` (-8, no `postSetupWorkspace*` pass-through).

Verification:
- Core `check-types` passes.
- Core: 283 passed, 28 skipped. CLI: 1522 passed, 10 skipped. `openPrPostTeardown`: 18 passed. `repo-template`: 4 passed.
- With the skips removed, every new case fails today for the intended reason. The `createOnce` cases fail with `not implemented`. The runtime, `runContextList`, `runLump` and `runExecutor` cases fail because `once` is missing from the input or runtime. The type compiles report the missing `once` and unused `@ts-expect-error` directives. The validate and plan cases fail because the config is still accepted. The bag case fails because `workspaceStrategy` is still present.

### impl stage
Working tree only. The marker commit for this stage does not exist yet.

Core (`packages/core/src/`):
- `types/Workflow.ts` (+9): `Once = <T>(fn: () => MaybePromise<T>, key?: string) => Promise<T>`, and `WorkflowInput.once: Once`.
- `helpers/createOnce/main.ts` (+36/-6 over the stub): a `Map` from key to `{ source, promise, warned }`. The first call stores `(async () => fn())()`, so a sync throw becomes a rejection. A rejection deletes the entry only if it is still the stored one. A different `fn.toString()` warns once per key through `logger?.warn` and returns the stored promise.
- `helpers/index.ts` (+1): exports `createOnce` from `@lumpcode/core`.
- `helpers/createWorkflowRuntime/main.ts` (+7/-1): `once?: Once` input, which defaults to `createOnce({ logger })`. Returned as `runtime.once`.
- `helpers/runContextList/main.ts` (+5): one `createOnce({ logger })` before the context loop, passed to every runtime. The workflow gets `once: runtime.once`.

CLI (`packages/apps/cli/`):
- Deleted `src/types/PostSetupWorkspaceFn.ts`, `src/types/WorkspaceStrategy.ts` and `src/utils/jsConfigToRunLumpInput/__fixtures__/local-config/hooks/postSetupWorkspace.js`.
- `src/types/PostSetupWorkspaceFnInput.ts` (+1/-7), `src/types/index.ts` (-2), `cli-types/src/types.ts` (-1) and `src/types/LumpJsConfig.ts` (-8).
- `src/utils/composeLumpWorkspaceFns/main.ts` (+3/-34): returns `setupWorkspaceFn: builtInSetup`. The teardown wrapper is unchanged, minus its now-redundant `!postTeardownWorkspaceFn` branch, which the early return already covers. `atDirectory` is no longer imported here.
- `src/utils/jsConfigToRunLumpInput/main.ts` (-11): no postSetup destructuring, mutual-exclusion check or setup hook resolution. The teardown resolution and `skipPostWorkspaceHooks` are unchanged.
- `src/utils/validateLumpJsConfigFields/main.ts` (+2/-1): both fields are appended to `REMOVED_IN_0_12` with the replacement from the requirements. `postSetupWorkspaceFn` leaves `MODULE_PATH_FIELDS`.

Tests: every `workflow-once: unskip` marker was removed and its `.skip` with it, across 11 cases in 10 files. The core type test's comment now reads "checks the once signature". The four recipe `main.unit.test.ts` files import `createOnce` and pass `once: createOnce()` (+2 each).

Verification:
- `npm run build` and `npm run check-types` (root) pass.
- Core: 306 passed, 5 skipped (all 5 predate this ticket).
- CLI: 1531 of 1532 passed. The one failure was `runWorkerSupervisor > kill -9 of the orchestrator`, a timing failure under full-suite load. That file passes 13/13 when run alone.
- Recipes: 154 passed. `scripts/repo-template.unit.test.mjs`: 4 passed.
- `postSetupWorkspace` appears in production source only in `REMOVED_IN_0_12`. `workspaceStrategy` remains only as the ignored `local.json` key (parent decision 15).
- CLI E2E (`test:e2e:ci`) was not run.

## Gap
### testImpl stage
- The four recipe `main.unit.test.ts` files (`featureBacklog`, `abstractionBacklog`, `abstractionFinder`, `backlog`) are unchanged. `once: createOnce()` needs `createOnce` exported from `@lumpcode/core`, and only the impl stage adds that export. Recipe unit tests are not type-checked (`packages/recipes/tsconfig.json` excludes them), so a missing `once` breaks nothing before then. The impl stage adds `once: createOnce()` (+2 each) after the export.
- The `runExecutor` worktree-and-hooks case records the workspace with plain workflow code (one context), not through `once(() => …)`. It stays live, so its lock, refresh and teardown checks keep running before and after the impl. `once` on a worker is covered by the new three-context case.
- `createOnce/main.ts` and `index.ts` are a throwing stub that `expect-test.yml` does not list. This follows the repo convention for a not-yet-implemented helper. The impl stage replaces it, moves the signature to `Once` in `types/Workflow.ts` and exports it from `helpers/index.ts`.
- The `jsConfigToRunLumpInput/__fixtures__/local-config/hooks/postSetupWorkspace.js` fixture is left for the impl stage (`expect.yml`). No test references it.
- Line counts: `runLump` workflow +138 vs +90 (five cases on a real repo with a shared helper); `createOnce` +161 vs +120 (a separate rejection case with concurrent waiters, and per-key warnings); runtime +38 vs +30. `validateLumpJsConfigFields` +30 vs +25 and the `planLumpFromJsConfig` skipped load-failure case (not in `expect-test.yml`) cover the acceptance criterion that `lump-plan` fails naming `once`. `composeLumpWorkspaceFns` is -121/+18 vs -120/+3, because of the skipped exact-bag case. `postWorkspaceHooks` is -75/+14 vs -70/+8, because of the live composed/skipped pair.

### impl stage
- One test edit beyond unskipping: `validateLumpJsConfigFields/unit.test.ts` "lists this ticket's fields…" (from `removed-fields`) required every replacement to be all lower case. The required replacement quotes `envFiles` and `refreshCommand`, so the check now covers only the first character, with a comment. The exact replacement text is fixed by the requirements and by the unskipped cases.
- Line counts are close to `expect.yml`. `createOnce/main.ts` is +36/-6 over the testImpl stub (vs +45 from nothing). `composeLumpWorkspaceFns` is -34/+3 (vs -35/+4). `jsConfigToRunLumpInput` is -11/+0 (vs -18/+1): the `PostSetupWorkspaceFn` import was one line, and nothing needed adding. `PostSetupWorkspaceFnInput` is -7/+1 (vs -4/+1), because the three-line comment became one line.
- The `docs` ticket still owns `PostSetupWorkspaceFn` / `WorkspaceStrategy` mentions in `packages/apps/cli/DOCS/config/types.md` and `.agents/memory/ontology/project.md`. This stage does not touch them.

## Review
### Problems found
- **A key could warn twice in one batch.** Cause: implementation error. `createOnce` kept `warned` on the stored entry, and a rejection deletes that entry. So "different callback joins an in-flight call that then rejects, the key is retried, then another different callback" warned a second time. Requirements goal 5 says once per key and batch. Fix: `createOnce/main.ts` keeps a `warnedKeys` set for the store's lifetime, and `Entry` loses `warned`. Test: `createOnce/unit.test.ts` "warns once per key for the whole batch, even when a rejection empties the key in between" fails without the fix (two warnings).

### Checked and sound
- Crash, kill -9, signal: the store is memory in the executor process and never persisted, so a crashed or aborted batch reruns `fn` in the next LumpExecution, as decision 9 says. An abort or timeout stops the branch (`runContextList/main.ts` breaks on `contextFailure`), so no later context awaits a store from a dead batch.
- Batch scope: `runExecutor/main.ts:274` and `runLumpFromJsConfig/main.ts:168` call `runLump` once per execution or run. `runLump` calls `runContextList` once, which creates one store before the loop (`runContextList/main.ts:199`). Concurrent branches get separate stores.
- Rejection timing: the cleanup `.catch` is attached before `once` returns, so it runs before any awaiting caller resumes. A retry right after the error therefore reruns `fn`. A sync throw becomes a rejection through the async wrapper. The attached `.catch` also prevents an unhandled rejection when the result is not awaited.
- The warning goes through the run logger: `runContextList` passes its `logger`, and the `runExecutor` integration test asserts the `WARN once: key "server"` line in `worker.log`.
- Removed fields: `getJsConfigFromLumpName` validates them for plan, run, executor and status. `postSetupWorkspaceFn` left `MODULE_PATH_FIELDS`, so a module path string is rejected by the removed-fields check and never resolved. Unit tests and the plan test cover both fields.
- Outside the diff: no production source in `packages/**/src`, `scripts`, `.lumpcode` templates or lump configs still uses `postSetupWorkspace*` (only `REMOVED_IN_0_12`). `workspaceStrategy` remains only as the ignored `local.json` key (decision 15). Website, `llms-full.txt` and `DOCS` mentions belong to the `docs` ticket.
- `createOnce` is the only once store. Every `WorkflowInput` built in typed code passes `once` (`check-types`), and the four recipe tests pass `createOnce()`.
- Teardown hooks are unchanged: dropping the `!postTeardownWorkspaceFn` branch is covered by the early return, and the `postWorkspaceHooks` tests (composed / `skipPostWorkspaceHooks`) pass.
- Spec silences:
  - After a rejection, the next stored callback becomes the key's reference source. This is consistent with "nothing is stored".
  - A different callback that joins an in-flight call shares its result or its error.
  - `fn` calling `once` on its own key deadlocks. The spec does not cover this, and it is left as is.
  - `fn` is not bound to the workflow signal. This is the same as any other user `await`.
- Tests re-run after the fix: core `createOnce`, runtime, `runContextList` and `runLump` workflow (107 passed), core `check-types`; CLI `runExecutor` integration, `validateLumpJsConfigFields`, `composeLumpWorkspaceFns`, `jsConfigToRunLumpInput`, `planLumpFromJsConfig`, `runLumpFromLumpName` (140 passed).
