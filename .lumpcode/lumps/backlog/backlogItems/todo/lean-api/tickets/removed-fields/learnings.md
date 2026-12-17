# Learnings

## Expected
### testImpl stage
`desc.yml` (priority 24, sub-ticket of `lean-api`, depends on `preset-version-sync`) and `requirements.md` (parent decisions 12, 13 and 15):
- `validateLumpJsConfigFields` owns `REMOVED_IN_0_12` (`{ field, replacement }`, in the order `steps`, `prompt`, `registerCommands`, `skipCommitAndPush`).
- All removed fields found give one failure on one line, `removedFieldsMessage(found)`, in list order, with the migration link.
- `MODULE_PATH_FIELDS` rejects a string where a function is expected, with `modulePathFieldsMessage` (import example from the first field found).
- Check order: removed fields, then module paths, then `WORKFLOW_REQUIRED`.
- Unknown keys, `lumpVariables` keys, `baseBranch` and `command` strings are never checked.
- `skipCommitAndPush`, `FilePath`, `resolveFnOrDefaultImport` and the warn-once machinery (with its `logger` input) go.

`expect-test.yml`: 14 test files.
- `validateLumpJsConfigFields/unit.test.ts` rewritten (-91/+120).
- Load tests in `getJsConfigFromLumpName` (-25/+45) and `lump-plan/workflow.unit.test.ts` (-40/+35).
- FilePath and `skipCommitAndPush` tests deleted in `jsConfigToRunLumpInput` (`workflowConfig`, `tsHooks`, `contextList`, `postWorkspaceHooks`, `general`, `workflowAgentSessions`) and in `resolveLumpDisabled`.
- Hook files become imports in `planLumpFromJsConfig` P2 and e2e TS-S2.
- Type tests in `typedVariables.types.test.ts` (+12) and `recipes.types.test.ts` (-2/+1).

There is no `testPlan.md` or `expect.yml`. This stage writes skipped tests and does not create `testPlan.md`.

## Landed
### testImpl stage
Working tree only. The marker commit for this stage does not exist yet. All files are under `packages/`.

- `apps/cli/src/utils/validateLumpJsConfigFields/unit.test.ts` (+141/-62). The warning tests are gone. The not-yet-existing exports (`REMOVED_IN_0_12`, `removedFieldsMessage`, `MODULE_PATH_FIELDS`) are read through the module namespace so the file loads today. `validate` passes no logger.
  - Live, true before and after: workflow passes unchanged; constants; no workflow → `WORKFLOW_REQUIRED`; `toto` and `lumpVariables { model, steps }` pass; `baseBranch: 'main'`, `command: 'claude'`, function or boolean `disabled` pass; a removed key set to `undefined` does not count.
  - Skipped: the list's first four entries and texts (lower case, no final period, no Markdown); the exact one-line message; each of the four fields alone fails; `skipCommitAndPush` + `steps` in reverse key order → list order, one line; `MODULE_PATH_FIELDS` contents (no `baseBranch`, `command`); exact module-path message for a string `workflow`; `workflow` + `disabled` named in one line with `workflow` in the example; string `disabled` with no workflow fails at the module-path check; a removed field wins over a module path and over a missing workflow.
- `apps/cli/src/utils/getJsConfigFromLumpName/unit.test.ts` (+77/-31). No `logger` argument (G5b too).
  - Skipped: G8 (steps/prompt/registerCommands → exact one line naming the three); G9 (`skipCommitAndPush`); G10 (`workflow: './workflow.ts'` → module-path message).
  - Live: G11 (the same `workflow.ts` imported in `config.ts` loads).
- `apps/cli/src/commands/lump-plan/workflow.unit.test.ts` (+61/-35). `resetRemovedFieldWarnings` and `REMOVED_FIELD_MESSAGES` are gone.
  - Skipped: per removed field (four), text and `--json` fail with exactly the one message; the prompt lump with no workflow fails with only the removed-fields message; a `workflow: './workflow.js'` lump fails with the module-path message.
  - Live: an unknown key plus `lumpVariables.steps` plans.
- `apps/cli/src/utils/jsConfigToRunLumpInput/testing/workflowConfig.unit.test.ts` (+3/-72): the two FilePath tests and the "ignores <field>" loop are deleted. A skipped case expects a string workflow to fail with `workflow must be a function (got string).`
- Deletions only:
  - `tsHooks.unit.test.ts` (-60): J1, J3, J4; J5 stays.
  - `contextList.unit.test.ts` (-13).
  - `postWorkspaceHooks.unit.test.ts` (-27).
  - `workflowAgentSessions.integration.test.ts` (-2).
  - `resolveLumpDisabled/unit.test.ts` (-10).
- `jsConfigToRunLumpInput/testing/general.unit.test.ts` (+37/-141): the `skipCommitAndPush` describe is replaced by two live cases in a git repo: shared mode's no-op pair does not commit; dedicated with a git lock commits.
- `apps/cli/src/utils/planLumpFromJsConfig/unit.test.ts` P2 and `apps/cli/src/e2e/ts-config-scenarios.test.ts` TS-S2: `config.ts` imports `./getContextList.ts`. Both pass.
- `apps/cli/src/types/typedVariables.types.test.ts` (+38): a skipped A1 case type-checks an in-memory module with the TypeScript compiler API (`semanticErrors`). The module puts `@ts-expect-error` on `workflow: './workflow.ts'`, `disabled: './off.ts'` and `skipCommitAndPush: true`, and the case expects no errors. Run unskipped today, it reports exactly three unused directives.
- `recipes/src/recipes/recipes.types.test.ts` (+1): a comment only; see Gap.

The verification command passes: `npm run build && npm run check-types && npm run test -w=@lumpcode/cli && npm run test:e2e:ci -w=@lumpcode/cli`. The CLI suite has 1487 passed and 25 skipped; e2e has 73 passed and 1 skipped.

## Gap
- `recipes.types.test.ts` still asserts `FilePath | WorkflowFn`. That file is in the recipes `check-types` (not a vitest skip), so asserting `WorkflowFn` now would break `check-types`. The impl stage makes that one-line change and drops the `FilePath` import, which stops compiling once `cli-utils` no longer exports `FilePath`.
- `expect-test.yml` puts the type case directly in `typedVariables.types.test.ts` as `@ts-expect-error` lines (+12). The cli-utils `check-types` (`tsconfig.typecheck.json`) also type-checks that file, so `it.skip` does not help: unused directives fail `check-types` today. The case therefore compiles a snippet at run time (+38). The impl stage only unskips it.
- Line counts are close to the estimates. `general.unit.test.ts` and `getJsConfigFromLumpName` are a little larger (+37 vs +35, +77 vs +45), because they add the live import case and full exact strings.
- No fixture files were deleted. The `__fixtures__/local-config` hook files used by the deleted J1/J3/J4, FilePath and `disabled` tests (`hooks/setup.ts`, `teardown.ts`, `disabled.js`, `postSetupWorkspace.js`, `postTeardownWorkspace.js`, `lumps/my-lump/getContextList.*`, `contextMatch.ts`, `contextOptions.ts`) may now be unused. The impl stage can remove them.

## Adjustments
- The verification run failed the first version of this stage. cli-utils' `check-types` reported `TS2578 Unused '@ts-expect-error' directive` three times on the skipped A1 case in `typedVariables.types.test.ts`. Rule for testImpl stages: a type assertion that only holds after impl cannot use `@ts-expect-error` or `expectTypeOf` in a skipped test, in any file a `tsc` project includes. Check it at run time with the compiler API instead.
