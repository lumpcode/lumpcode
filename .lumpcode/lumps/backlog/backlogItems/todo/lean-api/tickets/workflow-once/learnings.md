# Learnings

## Expected
### testImpl stage
`desc.yml` (priority 26, sub-ticket of `lean-api`, depends on `remove-lifecycle-hooks`) and `requirements.md` (parent decisions 9 and 10):
- `once<T>(fn, key = 'default'): Promise<T>` in `WorkflowInput`. The store comes from `createOnce({ logger? })`, a new core helper exported from `@lumpcode/core`. `runContextList` creates one store per call and passes it to `createWorkflowRuntime` (`runtime.once`). Without one, the runtime makes its own.
- Semantics: the first call runs `fn` and the value is reused for the rest of the batch. Concurrent calls share the in-flight promise. If `fn` throws or rejects, nothing is stored, every waiter gets the error, and the next call runs `fn` again. A different `fn.toString()` on a used key returns the stored value and `logger.warn`s once per key: `once: key "<key>" was first used with a different callback; returning its stored value.`
- `postSetupWorkspaceFn` and `postSetupWorkspaceCommand` are removed, with `PostSetupWorkspaceFn`, `PostSetupWorkspaceFnInput.workspaceStrategy` and `WorkspaceStrategy`. Both fields join `REMOVED_IN_0_12` with the replacement `call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree`. `postSetupWorkspaceFn` leaves `MODULE_PATH_FIELDS`. `postTeardownWorkspace*` is unchanged.

`expect-test.yml` lists 19 files: core `createOnce` (+120), `runLump` workflow (+90), runtime, `runContextList` and type tests; CLI `executorProject`, `runExecutor` integration (+55), `validateLumpJsConfigFields` (+25), `composeLumpWorkspaceFns` (-120), `postWorkspaceHooks` (-70), `planLumpFromJsConfig`, `runLumpFromLumpName`, the type test; recipes `openPrPostTeardown` and four `main.unit.test.ts` (`once: createOnce()`); `scripts/repo-template.unit.test.mjs`. There is no `testPlan.md` and this stage does not create one.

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

## Gap
### testImpl stage
- The four recipe `main.unit.test.ts` files (`featureBacklog`, `abstractionBacklog`, `abstractionFinder`, `backlog`) are unchanged. `once: createOnce()` needs `createOnce` exported from `@lumpcode/core`, and only the impl stage adds that export. Recipe unit tests are not type-checked (`packages/recipes/tsconfig.json` excludes them), so a missing `once` breaks nothing before then. The impl stage adds `once: createOnce()` (+2 each) after the export.
- The `runExecutor` worktree-and-hooks case records the workspace with plain workflow code (one context), not through `once(() => …)`. It stays live, so its lock, refresh and teardown checks keep running before and after the impl. `once` on a worker is covered by the new three-context case.
- `createOnce/main.ts` and `index.ts` are a throwing stub that `expect-test.yml` does not list. This follows the repo convention for a not-yet-implemented helper. The impl stage replaces it, moves the signature to `Once` in `types/Workflow.ts` and exports it from `helpers/index.ts`.
- The `jsConfigToRunLumpInput/__fixtures__/local-config/hooks/postSetupWorkspace.js` fixture is left for the impl stage (`expect.yml`). No test references it.
- Line counts: `runLump` workflow +138 vs +90 (five cases on a real repo with a shared helper); `createOnce` +161 vs +120 (a separate rejection case with concurrent waiters, and per-key warnings); runtime +38 vs +30. `validateLumpJsConfigFields` +30 vs +25 and the `planLumpFromJsConfig` skipped load-failure case (not in `expect-test.yml`) cover the acceptance criterion that `lump-plan` fails naming `once`. `composeLumpWorkspaceFns` is -121/+18 vs -120/+3, because of the skipped exact-bag case. `postWorkspaceHooks` is -75/+14 vs -70/+8, because of the live composed/skipped pair.
