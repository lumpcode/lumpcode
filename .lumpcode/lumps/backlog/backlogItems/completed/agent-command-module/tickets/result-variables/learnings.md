# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect.yml` for `result-variables` (impl stage, depends on `module-type`); no `testPlan.md`. The umbrella `agent-command-module/requirements.md` holds the decisions.

- Delete `StepVariables`. `SV extends StepVariables` becomes `RV extends JsonObject` in `WorkflowResult`, `WorkflowFn`, `HistoryEntry`, `ContextResult`, `RunLumpInput` / `runLump`, `runContextList`, `createWorkflowRuntime`, `LumpJsConfig`, both `defineConfig`, `Recipe` and the recipe factories. Everywhere else it goes away.
- The workflow history entry's `stepVariables` field becomes `variables`. This is the only runtime change.
- cli-utils: add `<Preset>PresetOptions = { permissions?: <Preset>AgentPermissions; outputDetail?: OutputDetail }`, delete `*PresetStepVariables` and `PresetSessionStepVariables` (`session.ts`), keep `*PresetLumpVariables`.
- This repo's `.lumpcode/` template, helper and six lumps drop `StepVariables` / the `CursorPresetStepVariables` argument.
- A type test showing that `WorkflowResult<RV>` types `variables`. `check-types`, package tests and `test:e2e:ci` pass. Docs are out of scope (`docs` ticket).

## Landed

Working tree, no marker commit yet.

- core: `types/StepVariables.ts` deleted and dropped from `types/index.ts`. `Workflow.ts`, `HistoryEntry.ts` (`variables?: RV`), `ContextResult.ts`, `usages/runLump/main.ts`, `helpers/runContextList/main.ts` (writes `variables`) and `helpers/createWorkflowRuntime/main.ts` now use `RV extends JsonObject`, imported from `./Json`.
- core tests: `types/typedVariables.types.test.ts` (SV → RV, `Entry['variables']`, a `@ts-expect-error` on `Entry['stepVariables']`, new case "WorkflowResult<RV> types variables and rejects a non-JSON value" that covers a wrong value type, a function value and `RV = { when: Date }`), `createWorkflowRuntime/unit.test.ts` (three stale `stepVariables: {}` arguments to `runAgentCall` removed), `runContextList/testing/general.unit.test.ts` and `usages/runLump/workflow.unit.test.ts` (history now asserts `variables`).
- CLI / cli-types: `types/LumpJsConfig.ts`, `utils/defineConfig/main.ts`, `cli-types/src/helpers/defineConfig.ts` use `<V, RV>`. `cli-types/src/types.ts` no longer exports `StepVariables`. `types/typedVariables.types.test.ts`, `utils/defineConfig/typedVariables.types.test.ts` and `AgentCommandModule.types.test.ts` (header comment only) updated.
- cli-utils: `presets/session.ts` deleted. `claudeCode`, `codex`, `copilot`, `cursor`, `grok`, `opencode` each export `<Preset>PresetOptions` (`OutputDetail` comes from `@lumpcode/cli-types`). `presets/index.ts` and `src/index.ts` re-export them. `defineHelpers.types.test.ts` and `defineHelpers.cli-types.types.test.ts` use RV. `presets/presetVariables.types.test.ts` now covers `*PresetOptions`: exact shape per preset, closed keys, permissions typed per preset, `outputDetail` limited to `loud | quiet`.
- recipes: `types/Recipe.ts`, `backlog/{main,types}.ts`, `featureBacklog/{main,types}.ts`, `abstractionBacklog/main.ts`, `abstractionFinder/main.ts` changed SV → RV.
- `.lumpcode/`: `templates/main.ts`, `helpers/explanationWorkflow.ts`, and the `config.ts` of `autoTriage`, `backlog`, `bugfixes`, `bugHunter`, `docs` and `qol`.
- Validation: `npm run build`, `npm run check-types`, core (273 passed, 5 skipped), cli-utils (66), recipes (153) and cli (1495) tests passed. `npm run test:e2e:ci -w=@lumpcode/cli` passed (50 tests).

## Gap

- `packages/core/src/types/Agent.ts`, `CommandOutputEvent.ts` and `packages/apps/cli/src/utils/createCliAgent/main.ts` are in `expect.yml` but not in the diff: `module-type` had already removed their `StepVariables` / `SV`.
- Files changed that `expect.yml` does not list: `runContextList/testing/general.unit.test.ts` and `runLump/workflow.unit.test.ts` (their history assertions follow the field rename), plus `AgentCommandModule.types.test.ts` (a comment).
- Line counts are close to the estimates. `presetVariables.types.test.ts` is −119/+87 (estimate −60/+40) because the test grew new `*PresetOptions` cases. `core/typedVariables.types.test.ts` is −25/+43 (estimate −25/+25) because of the new `WorkflowResult<RV>` case.
- The preset `defineConfig<PresetLump & Extra, PresetStep & Extra>` test cases now pass `Extra` as RV. `RV extends JsonObject` rejects preset lump types, because their `readonly string[]` permission fields are not `JsonValue`. For the same reason, the claude-code, codex and copilot `*PresetOptions` do not extend `JsonObject` today. This matters once a preset module is typed `AgentCommandModule<ClaudeCodePresetOptions>`.
- `test:e2e:ci` is a script of `@lumpcode/cli` only; the root has no `test:e2e:ci`.
- Leftover `StepVariables` mentions in READMEs, `DOCS/` and the website stay for the `docs` ticket.
