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

### impl stage
Unskip every `remove-lifecycle-hooks: unskip` case and make it pass, staying close to `expect.yml`: delete the core types and fields, `composeSetupFn` / `composeTeardownFn`, the preset `setup` / `teardown` and the four `define*` helpers; write `rejectCommandLifecycleExports`; route default `agent.prompt()` and module-object sessions through `createSession`; add `setupFn` / `teardownFn` to `REMOVED_IN_0_12`; update `packages/core/README.md`.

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

### impl stage
Working tree only; the marker commit for this stage does not exist yet. The 16 skipped cases are unskipped and their `unskip in the impl stage` comments removed (10 test files, +1/-2 or so each).

Core (`packages/core/`):
- Deleted `src/types/SetupFn.ts`, `TeardownFn.ts`, `ContextRunState.ts`; `types/index.ts` drops their exports.
- `types/Workflow.ts` (+1/-3), `Agent.ts` (-2), `BranchFn.ts` (-2), `HistoryEntry.ts` (-2): no `contextRunState` / `contextRunStateList`; `WorkflowResult.variables` documents it as the context's trace (history entry and `contextResults`).
- `helpers/runContextList/main.ts` (+5/-43): no `setupFn` / `teardownFn` params or calls; `branchFn({ contextList, lumpVariables })`; per context the workflow, then git add and commit; success data is `{ branchName, contextNames, contextResults }`.
- `usages/runLump/main.ts` (+1/-9): `RunLumpInput` loses `setupFn` / `teardownFn`; `RunLumpOutput.result` and the empty result lose `contextRunStateList`.
- `helpers/createWorkflowRuntime/main.ts` (-5): no `contextRunState` input, history field or `createAgent` key.
- `README.md` (+7/-46): `ContextRunState`, `setupFn`, `teardownFn` sections and diagram nodes gone; `contextRunStateList` replaced by `contextResults` in the examples; `gitAddCommitFn` runs "after the workflow"; the workflow paragraph says state is a local variable, cleanup a `try/finally`, the trace the returned `variables`.
- `helpers/runContextList/testing/testHelpers.ts` (-2): the `setupFn` / `teardownFn` lines the testImpl stage left behind.

CLI (`packages/apps/cli/`):
- `src/utils/rejectCommandLifecycleExports/main.ts` (stub replaced, 23 lines): fails on `setup` / `teardown` set to any value but `undefined`, message lists those found, names `createSession` and `MIGRATE_0_12_DOCS_URL`.
- `src/utils/createCliAgent/main.ts` (+24/-40): `prepareNamed` only loads and names the module (no `setup` call, no `<command>Setup`, no `setupSessionId`); a shared `preparedFrom(mod, name)` keeps a module's `createSession` for tags and module objects alike; a module object goes through `rejectCommandLifecycleExports` on use; `agent.prompt()` allocates its default session with `allocateSessionId` (`createSession` or a UUID); `readSessionArgs` reads a lone object with a `command` function as the module itself.
- `src/utils/jsConfigToRunLumpInput/main.ts` (+9/-39): no `setupFn` / `teardownFn`, `composeSetupFn` / `composeTeardownFn` deleted; `loadCommandModule` calls `rejectCommandLifecycleExports` (name = the cache key) and stops copying `setup` / `teardown`; a module object as the default `command` is checked at load.
- `src/utils/validateLumpJsConfigFields/main.ts` (+2/-2): the two `REMOVED_IN_0_12` entries; both leave `MODULE_PATH_FIELDS`.
- `src/types/AgentCommandModule.ts` (+1/-3), `ChatHistoryItem.ts` (-1), `planLumpFromJsConfig/main.ts` (-1).
- `src/presets/commands/{claude-code,codex,copilot,cursor,grok,opencode}.js` (-8 / -9 each): `setup` / `teardown` deleted; `createSession` already existed.
- `cli-types/src/helpers/define{Setup,Teardown}Fn.ts`, `defineCommand{Setup,Teardown}.ts` deleted; `helpers/index.ts` (-4), `types.ts` (-3).
- `cli-types/README.md` (+4/-3): the command-module example exports `createSession` instead of `defineCommandSetup`; the helper list drops the two command helpers.
- `cli-utils/src/defineCommandOptions.types.test.ts` (+1/-1): D6's module literal uses `createSession` instead of `setup`.
- `src/utils/createCliAgent/unit.test.ts`: one expectation changed (see Gap).

Verification: `npm run build` and `npm run check-types` pass. Core 284 passed, 5 skipped (pre-existing, not this ticket's). CLI 1531 passed, 0 skipped. cli-utils 68, recipes 154 passed. `npm run test:e2e:ci -w=@lumpcode/cli`: 73 passed, 1 skipped (opt-in repo-self suite). The acceptance `rg` finds only the `REMOVED_IN_0_12` entries, their tests and the core type test's `@ts-expect-error` absence checks.

## Gap
### testImpl stage
- `runContextList/testing/testHelpers.ts` keeps `setupFn` / `teardownFn` in `contextListParams` (-4 instead of -7). Today's `runContextList` calls both unconditionally, so removing them would break every live core test. The impl stage deletes those two lines.
- `rejectCommandLifecycleExports/main.ts` and `index.ts` are a throwing stub that `expect-test.yml` does not list. The repo convention lets tests import a not-yet-implemented util through a stub.
- `AgentCommandModule.types.test.ts` gets no `@ts-expect-error` for `setup`. That file is type-checked by the CLI and cli-utils `tsc` projects, where an unused directive fails `check-types` today. The check is a skipped run-time compile in `src/types/typedVariables.types.test.ts`, the file that already has `semanticErrors`. The core type case uses the same approach (+40 vs +10 estimated).
- Absence is checked through exact key sets or exact objects (workflow input, `branchFn` input, success data, empty `runLump` result, prompt history entry), not `not.toHaveProperty`. This follows the testing memory rule against absence-only assertions. The preset test checks that every preset passes `rejectCommandLifecycleExports` rather than "exports no setup".
- Line counts: `createCliAgent` (+112/-78 vs +55/-85) and `rejectCommandLifecycleExports` (+80 vs +65) are larger than estimated, because they cover module objects as both argument and default command and use exact messages. The integration test is smaller (+60 vs +75).
- Not changed: `getJsConfigFromLumpName` and `lump-plan` load tests for `setupFn` / `teardownFn` (not in `expect-test.yml`). Every load goes through `validateLumpJsConfigFields`, which the new cases cover.

### impl stage
- `createCliAgent/unit.test.ts` "creates the sessions of a module object with its createSession" expected `createSession` to get `{ model: undefined }` for `agent.session({ command: module })`. The lump-level model (`lump-model` in `openAgent`) applies, as it does for tags in the live test above it, so the expectation became `{ model: 'lump-model' }`.
- `agent.session(module)` with no options used to read the module as session options and drop everything but `command`, so a module object's `createSession` and the rejection never ran. `readSessionArgs` now treats a lone object whose `command` is a function as the module. Not named in `expect.yml`, needed by the skipped tests.
- Files outside `expect.yml`: `cli-types/README.md` (showed `defineCommandSetup`), `cli-utils/src/defineCommandOptions.types.test.ts` (a `setup` key failed `check-types`), `runContextList/testing/testHelpers.ts` (planned by the testImpl stage).
- Line counts: `createCliAgent` +24/-40 vs +12/-28 (the `preparedFrom` helper and the lone-module branch). `rejectCommandLifecycleExports/main.ts` replaces the stub (+16/-5, 23 lines vs +30). `validateLumpJsConfigFields` +2/-2 vs +4/-1 (one line per entry). The rest is within a few lines of the estimates.
- `DOCS/config/types.md` still names `defineCommandSetup` / `defineCommandTeardown`: `DOCS/` belongs to the `docs` ticket.

## Adjustments
### impl stage
- `lump-plan/unit.test.ts` (F1, F3 and two mode cases) failed locally: it reuses a fixed `~/.lumpcode-test-plan-ddb-global`, whose `commands/presets/0.11.0` held presets installed before this change. The CLI version is still 0.11.0, so they were never refreshed and the new rejection fired. Removing that test-only cache folder fixed it; a fresh CI machine is unaffected. Any dev machine that ran the CLI tests before this change needs the same cleanup until the version bumps.

## Review
### impl stage
Problems found:
- **Concurrent first `agent.prompt()` calls created two default sessions** (implementation error). `createCliAgent/main.ts` `prompt()` set `defaultPromptSession` only after `await allocateSessionId(...)`, so `Promise.all([agent.prompt(a), agent.prompt(b)])` called `createSession` twice, ran the prompts in different sessions and kept the last one. Before the change, a preset's `setup` ran once inside the cached `prepareNamed` promise, so both prompts shared one session: a regression. Fix: `defaultPromptSession` is a `Promise<AgentSession>`, shared by concurrent callers and cleared when it rejects, so a failed `createSession` is retried on the next prompt. Tests in `createCliAgent/unit.test.ts`: "creates one agent.prompt() session when the first prompts run concurrently" (fails without the fix: 2 sessions) and "retries the agent.prompt() session after createSession fails" (stops the fix from caching a rejection).
- Stale comment in `readSessionArgs` ("alone, a module reads as options") now says a lone object whose `command` is a function is the module.
- **Not fixed, spec gap:** decision 16 rejects presets with no exception because decision 17 "keeps installed presets current". That holds only when the CLI version changes. The feature branch is still `0.11.0`, and `~/.lumpcode/commands/presets/0.11.0/` already exists on any machine that ran a dev build of `preset-version-sync`. `ensurePresetCommandsInstalled` installs only a missing folder, so it keeps the old presets, which still export `setup`. Every agent call from a dev build of this branch then fails (see Adjustments). Released users are not affected: 0.11 used the root `presets/` folder, and 0.12.0 gets a new folder. Fix it with `lumpcode reset-presets` on each dev machine or worker that runs this branch, or bump the version before a worker runs it. Decide at release whether `ensurePresetCommandsInstalled` should also refresh a folder whose files differ from the bundle.

Checked and sound:
- Crash / kill -9 / timeout / signal: no guarantee depends on cleanup anymore. `runContextList` checks `signal.aborted` before the workflow and `teardownWorkspaceFn` still runs, as the S2 / S3 tests in `timeoutAbort.unit.test.ts` show. No state is persisted beside the history entry's `variables`.
- Code outside the change: `rg` finds no `setupFn` / `teardownFn` / `contextRunState` / module `setup` / `teardown` in `packages/apps/cli/src`, recipes, `.lumpcode/` lumps or templates, except `REMOVED_IN_0_12` and tests. `DOCS/` still names them; that belongs to the `docs` ticket.
- Every path that loads a command module reaches `rejectCommandLifecycleExports`: `loadCommandModule` (tags, file refs, presets), the default module object at load (`jsConfigToRunLumpInput/main.ts:282`), and module objects on use (`createCliAgent/main.ts` `resolvePrepared`).
- `rejectCommandLifecycleExports` rejects any value except `undefined` and names `createSession` and the migration URL, as the tests require.
- `setupFn` / `teardownFn` are in `REMOVED_IN_0_12` and out of `MODULE_PATH_FIELDS`, so a module-path string gets the removed-field message, not a path error.
- Core: `branchFn` gets `{ contextList, lumpVariables }`, the success data has exactly `branchName`, `contextNames` and `contextResults`, and history entries have no `contextRunState`. Exact-key tests cover all three. History files written before this change still load (no strict key check).
- `readSessionArgs` reads a lone object with a function `command` as the module. That does not change plain session options with a command function: `promptOptionsOnly` still filters the options, and the rejection check finds no `setup` key.
- Scope: `cli-types/README.md` and `defineCommandOptions.types.test.ts` are outside `expect.yml` but were needed for `check-types`. Nothing beyond decisions 8 and 16 was added.
