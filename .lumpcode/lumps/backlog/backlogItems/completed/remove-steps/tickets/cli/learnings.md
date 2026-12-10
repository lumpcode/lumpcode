# Learnings

## Expected

From `desc.yml`, `requirements.md` and `expect.yml` (the umbrella `remove-steps/requirements.md` holds the messages; there is no `testPlan.md`):

- `workflow` required in `LumpJsConfig`; `steps`, `prompt`, `registerCommands` leave the type.
- A config that still sets one of them: ignored, one warning per field, once per lump per process, in `run`, `lump-plan` and the daemon. No `workflow`: `workflow is required.` One util (`validateLumpJsConfigFields`) owns the checks; `getJsConfigFromLumpName` calls it.
- The CLI stops building `steps` for `runLump` and calling `collectStepsForContext`.
- `lump-plan` loses `run` (text and `--json`), `--prompts` and `promptsByContext`.
- Removed: `normalizeSteps`, `resolveSteps`, `preRegisterCommands` and the steps-only command-setup loop, the steps transcript header, the 0.11 deprecation warning, `LumpJsConfigSteps`, the steps re-exports and `define*` helpers of `cli-types` / `cli-utils`.
- Done when: one test per removed field plus a missing-`workflow` test, `--prompts` rejected, `npm run check-types`, the CLI tests and `npm run test:e2e:ci` pass.

## Landed

Working tree, no marker commit yet. Every expected file landed:

- New util `src/utils/validateLumpJsConfigFields/` (`main.ts`, `index.ts`, `unit.test.ts`). It exports `validateLumpJsConfigFields`, `resetRemovedFieldWarnings`, `MIGRATE_0_12_DOCS_URL`, plus `REMOVED_FIELD_MESSAGES` and `WORKFLOW_REQUIRED` for the tests. The fields are stripped from the returned config. A warning is recorded as given only when a logger is passed.
- `getJsConfigFromLumpName` takes `logger?` and calls the util. `runLumpFromLumpName`, `discoverLoadableLumps` and `planLumpFromJsConfig` pass their logger.
- `jsConfigToRunLumpInput/main.ts` (−421 / +21): workflow only. `resolveWorkflowField` fails with `WORKFLOW_REQUIRED` when the field is missing and keeps the non-function check. `composeSetupFn` only runs the user setup. Deleted `normalizeSteps.ts`, `makePromptFnFromTemplate/`, `resolvePromptTemplateString/`, and the tests `stepsDeprecation`, `promptCommandSteps` and `validationLoopSteps`.
- `lump-plan`: `run`, the `prompts` option and depth, `promptsByContext` and the prompt listing removed (`commands/lump-plan/main.ts`, `planLumpFromJsConfig/main.ts`).
- `liveStepOutput.ts`: `formatLiveStepHeader` and the `workflowCall` switch are gone. Every start event gets the workflow call header.
- Types: `LumpJsConfig.ts` (`workflow` required, `command: CommandTag | FilePath | CommandFn`), `LumpJsConfigSteps.ts` deleted, `LumpJsConfigPostCommandExecFn.ts` returns `LumpJsConfigStep | LumpJsConfigStep[]`. `cli-types/src/types.ts`, `helpers/index.ts` and the three `define*` files, and `cli-utils/src/utils.ts` are cleaned.
- Tests rewritten as the expect listed: `lump-plan/workflow.unit.test.ts` (a warning per field in text and `--json`, no workflow, `--prompts` rejected through `addCommand` and Commander's `commander.unknownOption`), `getJsConfigFromLumpName/unit.test.ts` (G7 no workflow, G8 removed fields), `validateDaemonLaunch/unit.test.ts`, `workflowConfig`, `fileReferences`, `tsHooks`, `testHelpers` (`stubWorkflow` and `agentCommandOf`, which loads a command module through `createAgent`), `general`, `workflowAgentSessions`, `liveStepOutput`, `planLumpFromJsConfig`, `recipeWorkflow`, `repoLumps`, `lump-create`, the `defineConfig` tests, `typedVariables`, and the cli-utils type tests.
- Validation: `npm run check-types` passes, CLI tests pass (190 files, 1495 tests), cli-utils and recipes tests pass, and `npm run test:e2e:ci` passes.

Line counts are close to the estimates. `jsConfigToRunLumpInput/main.ts` is −421 / +21 against −365 / +15: the deleted `loadCommandModule` caller code and imports were larger than estimated. `lump-create/unit.test.ts` is −48 / +9 against −10 / +2, because the JSON stub test was rewritten (see Gap).

## Gap

Files the expect did not list:

- `src/commands/run/main.ts` (+7 / −1): `run` loaded the config first through `resolveEffectiveDiscoveryBranch` with no logger, so a no-workflow lump failed without its removed-field warning. The first load (`jsConfForVerbose`) now runs before discovery with a `createCliLogger({ json })` logger. With `--json`, the console logger drops warnings by design, so only text `run` prints them.
- `src/utils/validateDaemonLaunch/main.ts` (−12 / +2): its quiet pre-scan passed a no-op logger. That load used up the once-per-process warning without printing it. It now passes no logger, which is just as quiet and leaves the warning for the scan that follows.
- `src/utils/jsonConfigToJsConfig/main.ts`: the result is cast `as unknown as LumpJsConfig<V>`, because a JSON config has `steps` / `prompt` and no `workflow`. The `json-configs` ticket deletes it.
- `src/utils/ensurePresetCommandsInstalled/unit.test.ts`: an unknown default command no longer fails at resolve (that was `preRegisterCommands`). It now fails on the first agent call.
- `src/e2e/ts-config-scenarios.test.ts` TS-S3: a `config.json` lump now fails `run --json` with `workflow is required.`. The `json-configs` expect deletes TS-S3.
- `packages/recipes/src/recipes/recipes.types.test.ts`: `featureBacklog(...).workflow` is typed `FilePath | WorkflowFn` with no `| undefined`, because `workflow` is required.
- `src/utils/defineConfig/unit.test.ts`: the fixtures carry `workflow` and a `command` replaces `registerCommands`, as the expect said. The file just changed a few more lines than estimated.

Behavior until `json-configs` lands: every `config.json` lump fails with `workflow is required.` (and gets a `prompt` / `steps` warning). `lump-create --config json` still writes a JSON stub that no longer loads. `lump-create/unit.test.ts` asserts that, and its stub-format loop drops `json`.

Unused fixtures stay for later tickets: `__fixtures__/local-config/hooks/prompt.ts`, `postCommandExec.*` and `lumps/my-lump/prompts/`.

## Adjustments

- Once per process is keyed by config folder, lump and field. A load **without** a logger does not count as warned. Otherwise the many logger-less loads (`resolveEffectiveDiscoveryBranch`, `resolveTargetLumpNames`) would hide the warning before `run` or the daemon could print it.
- The warning is once per process in `lump-plan` too (the old `stepsDeprecationWarning: 'always'` option is gone). Each CLI invocation is its own process; tests call `resetRemovedFieldWarnings()` between the text and `--json` plans.
- On a load failure, `lump-plan` puts the collected warnings before the error in the failure message (`<warning>\nworkflow is required.`), so a 0.11 steps lump says why it fails.
- Command modules always load on first use (`createCliAgent`). Pre-registering the top-level `command` went with `preRegisterCommands`, so an unknown command tag now fails the first `agent.prompt()`, not the resolve.
