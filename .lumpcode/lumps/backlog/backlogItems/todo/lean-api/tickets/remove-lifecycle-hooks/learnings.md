# Learnings

## Expected
### testImpl stage
`desc.yml` (priority 25, sub-ticket of `lean-api`, depends on `removed-fields`) and `requirements.md` (parent decisions 8 and 16):
- Core drops `SetupFn`, `TeardownFn`, `ContextRunState`, `WorkflowInput.contextRunState`, `CreateAgentInput.contextRunState`, `BranchFn`'s `contextRunStateList`, `HistoryEntry.contextRunState`, and `contextRunStateList` from `runContextList` / `RunLumpOutput.result`. Per context: workflow, then git add and commit. `contextResults[i].result.variables` is the trace.
- `setupFn` / `teardownFn` join `REMOVED_IN_0_12` with their replacements and leave `MODULE_PATH_FIELDS`.
- Command modules lose `setup` / `teardown`. `createSession` alone creates sessions, including the default `agent.prompt()` session and the sessions of a module object. No `<command>Setup` key.
- `rejectCommandLifecycleExports({ module, name })` is the only check. Its callers are `loadCommandModule` (tags, file refs, presets) and `createCliAgent` for a module object. Its message names `createSession` and the migrate-0-12 URL.
- The four `define*` helpers and the re-exports go. So do the `hooks/setup.*` and `teardown.*` fixtures.

`expect-test.yml` lists 46 files: core runContextList, runLump, runtime, history and type tests; CLI `createCliAgent`, `rejectCommandLifecycleExports` (new, +65), the integration test (+75), presets, `validateLumpJsConfigFields` (+20) and type tests; mocked `runLump` results; fixtures; the E2E harness; and recipe, website and script fixtures. There is no `testPlan.md` and this stage does not create one.

## Landed
### testImpl stage
Working tree only. The marker commit for this stage does not exist yet. New cases are `it.skip` / `describe.skip` with a `remove-lifecycle-hooks: unskip in the impl stage.` comment.

Core (`packages/core/src/`):
- `helpers/runContextList/testing/teardownOnFailure.unit.test.ts` (+11/-98): F1, F2, F3 and W3 are deleted. The recorder no longer records `teardownFn`. N1, W1, W2, G1, O1, O2 and M1 expect the order without it. They are live and pass before and after the impl.
- `helpers/runContextList/testing/timeoutAbort.unit.test.ts` (+8/-39): S6 (abort during `setupFn`) is deleted. S2 and S3 expect `['teardownWorkspaceFn']`.
- `helpers/runContextList/testing/testHelpers.ts` (+1/-4): `recordingTeardownAndGit` became `recordingWorkspaceTeardownAndGit`, without `teardownFn`.
- `helpers/runContextList/testing/general.unit.test.ts` (+67/-42):
  - Live: the workflow-input case without `setupFn` / `contextRunState`, and the `contextResults` entries carrying each workflow's `variables` (absent when none).
  - Skipped: the workflow input's exact key set; `branchFn` called with exactly `{ contextList, lumpVariables }`; the success data's exact keys (`branchName`, `contextNames`, `contextResults`).
- `usages/runLump/unit.test.ts` (+8/-24): `setupFn` / `teardownFn` are dropped from every input.
  - Live: `contextResults` carry each context's variables.
  - Skipped: the empty result equals `{ updatedGroupStatusRecord, branchName: '', contextNames: [] }`.
- `usages/runLump/workflow.unit.test.ts` (-2).
- `helpers/createWorkflowRuntime/unit.test.ts` (+22/-2): `contextRunState` is dropped from both runtime inputs. Skipped: a prompt history entry's exact key set.
- `utils/historyFile/unit.test.ts` (+2/-8): `contextRunState` is gone from entries and YAML. The deep-equal round trip is now a `workflow` entry with `variables`.
- `types/typedVariables.types.test.ts` (+40/-17): C9 keeps only `BranchFn`, and "SetupFn gains optional sessionId" is deleted. Skipped: a run-time `semanticErrors` compile, with `@ts-expect-error` on `WorkflowInput['contextRunState']`, `CreateAgentInput['contextRunState']` and `BranchFn`'s `contextRunStateList`. Unskipped today, it reports exactly three unused directives.

CLI (`packages/apps/cli/`):
- `src/utils/rejectCommandLifecycleExports/unit.test.ts` (+80, `describe.skip`): command only, and command with `createSession` / `presentOutput`, pass. `setup`, `teardown` or both fail with the exact message (`exports setup`, `exports teardown`, `exports setup and teardown`). The module name is used. `undefined` passes, and any other value (`null`, `false`, `0`, `''`, a string, `{}`) fails.
- `src/utils/rejectCommandLifecycleExports/main.ts` + `index.ts`: a stub that throws `not implemented` (repo convention for not-yet-implemented utils).
- `src/utils/createCliAgent/unit.test.ts` (+112/-78). `contextRunState`, `TeardownParams` and `teardownUsed` are gone.
  - Live: the `agent.prompt()` session comes from `createSession` on the first prompt and is reused; `agent.session('alpha')` calls `createSession` exactly once and runs nothing; every call gets a session id from `createSession`, a UUID or the author; only the used commands load.
  - Skipped: a tag whose module still has `setup` / `teardown` calls only `createSession`; a module object's `session()` uses its `createSession`; a default module object's `agent.prompt()` uses its `createSession` once; a module object exporting `setup` rejects on first use with the `createSession` message and never runs `setup`.
- `src/utils/jsConfigToRunLumpInput/testing/workflowAgentSessions.integration.test.ts` (+60/-22). alpha and beta use `createSession`, which appends each id to `created.txt`.
  - Live: the default prompt uses `alpha-1` and beta uses `beta-1`; `created.txt` holds exactly those two ids.
  - Skipped: a `.lumpcode/commands/old.ts` exporting `setup` and `teardown`, as the default command, fails `jsConfigToRunLumpInput` with the message.
- `src/presets/commands/session.unit.test.ts` (+9/-12): the preset `setup` case is deleted. Skipped: each preset passes `rejectCommandLifecycleExports` and exports `command` and `createSession`.
- `src/utils/validateLumpJsConfigFields/unit.test.ts` (+24, `describe.skip`): `setupFn` and `teardownFn`, each as a function or a module path, fail with the removed-fields message and their replacement. With `steps`, one line lists steps, setupFn, teardownFn.
- `src/types/AgentCommandModule.types.test.ts` (+5/-7): A4 uses `createSession` instead of `setup` / `teardown`. `src/types/typedVariables.types.test.ts` (+13): a skipped run-time compile where `@ts-expect-error` marks a module literal with `setup` and one with `teardown`.
- `cli-utils/src/defineHelpers.types.test.ts` (-24): the four helpers and the `SetupFn` / `TeardownFn` assertions are gone.
- `src/utils/ensurePresetCommandsInstalled/unit.test.ts` (+4/-6): the copilot case expects a UUID from `createSession`; the helper drops `contextRunState`.
- `src/utils/resolveImportable/unit.test.ts` (+2/-4): the `.ts` fixture exports `command` and `createSession`.
- `contextRunState` / `contextRunStateList` / `setupFn` assertions removed (1 to 8 lines each):
  - `jsConfigToRunLumpInput`: `tsHooks.unit.test.ts`, `testing/general.unit.test.ts` (and its unused `SetupFn` / `TeardownFn` import), `testing/testHelpers.ts`
  - `runLumpFromJsConfig`, `runLumpFromLumpName`, `shouldPromptSharedRunReview`
  - `commands/run`, and `commands/setup/testing/{general,jsTsStubs,resume}`
- Fixtures: `setup` / `teardown` are removed from `global-config/commands/test-agent.js`, `local-config/commands/{test-agent.js,test-agent.ts,second-agent.js}` and `lumps/my-lump/agents/file-agent.js`. `local-config/hooks/{setup,teardown}.{js,ts}` are deleted.
- E2E harness: `createE2eAgentCommandModule.ts` and `createE2ePathAgent.ts` generate `command` only.

Elsewhere: `contextRunState: {}` is removed from the four recipe `main.unit.test.ts` files, `website/seo/installPromptDryRun.unit.test.ts` and `scripts/explanation-workflow.unit.test.mjs`.

Verification:
- `npm run build` and `npm run check-types` pass.
- Core: 277 passed, 12 skipped. CLI: 1507 passed, 24 skipped. Recipes: 154 passed. The script and website tests pass. `test:e2e:ci`: 73 passed, 1 skipped (the opt-in repo-self suite).
- With the skips removed, every new skipped case in core, `createCliAgent` and `rejectCommandLifecycleExports` fails today, each for the intended reason.

## Gap
- `runContextList/testing/testHelpers.ts` keeps `setupFn` / `teardownFn` in `contextListParams` (-4 instead of -7). Today's `runContextList` calls both unconditionally, so removing them would break every live core test. The impl stage deletes those two lines.
- `rejectCommandLifecycleExports/main.ts` and `index.ts` are a throwing stub that `expect-test.yml` does not list. The repo convention lets tests import a not-yet-implemented util through a stub.
- `AgentCommandModule.types.test.ts` gets no `@ts-expect-error` for `setup`. That file is type-checked by the CLI and cli-utils `tsc` projects, where an unused directive fails `check-types` today. The check is a skipped run-time compile in `src/types/typedVariables.types.test.ts`, the file that already has `semanticErrors`. The core type case uses the same approach (+40 vs +10 estimated).
- Absence is checked through exact key sets or exact objects (workflow input, `branchFn` input, success data, empty `runLump` result, prompt history entry), not `not.toHaveProperty`. This follows the testing memory rule against absence-only assertions. The preset test checks that every preset passes `rejectCommandLifecycleExports` rather than "exports no setup".
- Line counts: `createCliAgent` (+112/-78 vs +55/-85) and `rejectCommandLifecycleExports` (+80 vs +65) are larger than estimated, because they cover module objects as both argument and default command and use exact messages. The integration test is smaller (+60 vs +75).
- Not changed: `getJsConfigFromLumpName` and `lump-plan` load tests for `setupFn` / `teardownFn` (not in `expect-test.yml`). Every load goes through `validateLumpJsConfigFields`, which the new cases cover.
