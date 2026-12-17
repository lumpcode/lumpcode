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

### impl stage
`expect.yml` lists 22 source files:
- `validateLumpJsConfigFields/main.ts` (-35/+75): `RemovedLumpField`, `REMOVED_IN_0_12`, `removedFieldsMessage`, `MODULE_PATH_FIELDS`, `modulePathFieldsMessage`, check order, no logger.
- `getJsConfigFromLumpName` and its six callers lose `logger`.
- `resolveFnOrDefaultImport` is deleted. `resolveLumpDisabled` loses `options`.
- `jsConfigToRunLumpInput` (-50/+15) uses the function fields as given and drops `skipCommitAndPush` and the dead FilePath `baseBranch` branch.
- `FilePath` / `FilePathOrString` are deleted with their exports. `LumpJsConfig` (-16/+8) loses them.
- `migrate-0-12.md` (-8/+6) shows the new one-line error.
- This stage also unskips the testImpl tests.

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

### impl stage
Working tree only. The marker commit for this stage does not exist yet.

Source, all under `packages/apps/cli/`:
- `src/utils/validateLumpJsConfigFields/main.ts` (+48/-28). `REMOVED_IN_0_12` holds the four entries. `removedFieldsMessage` builds one line. `MODULE_PATH_FIELDS` lists the nine function fields. `modulePathFieldsMessage(found: { field, value }[])` puts the first field in the import example. `validateLumpJsConfigFields` checks removed fields (value not `undefined`), then string function fields, then `WORKFLOW_REQUIRED`. It returns the config unchanged and takes no logger.
- `src/utils/getJsConfigFromLumpName/main.ts` (+2/-4) drops `logger`.
- `logger` dropped at the call sites:
  - `src/commands/run/main.ts` (+2/-7)
  - `src/utils/discoverLoadableLumpNames/main.ts` (+1/-1)
  - `src/utils/runExecutor/main.ts` (+1/-1)
- `logger` and `lumpImportBasePath` dropped, `resolveLumpDisabled(jsConfig.disabled)`:
  - `src/utils/runLumpFromLumpName/main.ts` (+2/-5)
  - `src/utils/planLumpFromJsConfig/main.ts` (+2/-5)
  - `src/utils/discoverBranch/main.ts` (+2/-5)
- `src/utils/resolveFnOrDefaultImport/` deleted (-11).
- `src/utils/resolveLumpDisabled/main.ts` (+2/-8): it calls the function directly. It keeps the `Success | Failure<string>` return type, because its three callers read `.data` as the failure message.
- `src/utils/jsConfigToRunLumpInput/main.ts` (+27/-99):
  - `resolveWorkflowField` is synchronous: missing → `WORKFLOW_REQUIRED`, non-function → `workflow must be a function (got <type>).`
  - `resolveConcreteBaseBranch` calls a function `baseBranch` directly.
  - `needsRawContextsEarly` is `typeof baseBranch === 'function'`.
  - `resolveGetContextListFn` and `resolvePostWorkspaceHook` (now synchronous) use the fields as functions.
  - `fnImportOptions` became `commandImportBasePath`, used only for command modules.
  - `gatedGitFns`: shared → `makeSharedNoopGitFns`, git lock → `makeGatedGitFns`, else the core defaults.
- `src/utils/resolveLumpBranches/main.ts` (+1/-1) is a comment change.
- Types:
  - `src/types/FilePath.ts` and `FilePathOrString.ts` deleted.
  - `src/types/index.ts` (-2) and `cli-types/src/types.ts` (-2) drop their exports.
  - `src/types/LumpJsConfig.ts` (+13/-20): the mapped keys keep their own type, function fields take functions only, `contextListJson` is `string | ContextListJsonValue`, and `skipCommitAndPush` is gone.
- `DOCS/reference/migrate-0-12.md` (+3/-5): "Steps become a workflow" says the load fails and shows the one-line message for the three fields.

Tests:
- Every `it.skip` from testImpl is now `it`:
  - `validateLumpJsConfigFields/unit.test.ts`
  - `getJsConfigFromLumpName/unit.test.ts` (G8–G10)
  - `lump-plan/workflow.unit.test.ts`
  - `workflowConfig.unit.test.ts`
  - `typedVariables.types.test.ts` (A1; its testImpl comment is reworded)
- `recipes/src/recipes/recipes.types.test.ts` (+1/-3) asserts `WorkflowFn` and drops the `FilePath` import, as testImpl planned.

Verification passes:
- `npm run build` and `npm run check-types`.
- CLI tests: 1512 passed, 0 skipped. The 25 testImpl skips now pass.
- `test:e2e:ci`: 73 passed, 1 skipped (the opt-in repo-self suite).
- Recipes tests: 154 passed.
- Production sources (`packages/**/src` outside tests) contain no `resolveFnOrDefaultImport`, `FilePath` or `REMOVED_FIELD_MESSAGES`. `skipCommitAndPush` appears only in `REMOVED_IN_0_12`.

## Gap
- `recipes.types.test.ts` still asserts `FilePath | WorkflowFn`. That file is in the recipes `check-types` (not a vitest skip), so asserting `WorkflowFn` now would break `check-types`. The impl stage makes that one-line change and drops the `FilePath` import, which stops compiling once `cli-utils` no longer exports `FilePath`.
- `expect-test.yml` puts the type case directly in `typedVariables.types.test.ts` as `@ts-expect-error` lines (+12). The cli-utils `check-types` (`tsconfig.typecheck.json`) also type-checks that file, so `it.skip` does not help: unused directives fail `check-types` today. The case therefore compiles a snippet at run time (+38). The impl stage only unskips it.
- Line counts are close to the estimates. `general.unit.test.ts` and `getJsConfigFromLumpName` are a little larger (+37 vs +35, +77 vs +45), because they add the live import case and full exact strings.
- No fixture files were deleted. The `__fixtures__/local-config` hook files used by the deleted J1/J3/J4, FilePath and `disabled` tests (`hooks/setup.ts`, `teardown.ts`, `disabled.js`, `postSetupWorkspace.js`, `postTeardownWorkspace.js`, `lumps/my-lump/getContextList.*`, `contextMatch.ts`, `contextOptions.ts`) may now be unused. The impl stage can remove them.

### impl stage
- Four docs outside `expect.yml` named `skipCommitAndPush`, or a module path for `disabled`. They now match the CLI:
  - `DOCS/start/run.md` (-1)
  - `DOCS/start/terms.md` (+1/-1)
  - `DOCS/config/lump.md` (+1/-2: the `skipCommitAndPush` row goes, and `disabled` is a boolean or a function)
  - `DOCS/reference/commands.md` (+1/-1: "unless the workflow returns `{ push: false }`")
- `jsConfigToRunLumpInput/main.ts` removed more than estimated (-99 vs -50). Removing the hook, sourcing and `baseBranch` import paths took out more lines than the estimate counted. `validateLumpJsConfigFields/main.ts` is smaller than estimated (+48 vs +75).
- The `__fixtures__/local-config` hook files that testImpl flagged are kept. Some (`hooks/setup.ts`, `lumps/my-lump/getContextList.*`) are still referenced by other tests, and the rest may be loaded through path strings. Pruning them is a follow-up.
- `website/public/docs/` still has the old `skipCommitAndPush` text. That folder is untracked generated output.

## Adjustments
- The verification run failed the first version of this stage. cli-utils' `check-types` reported `TS2578 Unused '@ts-expect-error' directive` three times on the skipped A1 case in `typedVariables.types.test.ts`. Rule for testImpl stages: a type assertion that only holds after impl cannot use `@ts-expect-error` or `expectTypeOf` in a skipped test, in any file a `tsc` project includes. Check it at run time with the compiler API instead.

## Review
### Problems found
- **User docs still said module paths load and removed fields are ignored** (implementation error: the impl stage fixed four docs but not every page describing the behavior it changed). Fixed:
  - `DOCS/config/lump.md`: "ignored with a warning" now says the load fails, and names `skipCommitAndPush`. "Field forms" shows an inline or imported function instead of `getContextListFn: './tickets.ts'`.
  - `DOCS/author/contexts.md`: the module-path sentence and "(or module path)" for `contextOptionsFn`.
  - `DOCS/config/advanced.md` and `DOCS/config/types.md`: "`*Fn` is … or a string path to a module".
  - `DOCS/reference/troubleshooting.md` "removed in 0.12.0": it described the old warnings. It now gives the two load errors and `workflow is required.`
  - `.agents/skills/lumpcode/SKILL.md` (two table rows and the pre-0.12 paragraph) and `.agents/memory/ontology/lump.md` (`disabled` had a `FilePath` form).
  - No test reads these pages. The `docs` ticket still owns the full lean-API rewrite.
- **The worker half of the first acceptance criterion had no test** (test gap; the spec names the worker but expect-test.yml only covers `getJsConfigFromLumpName` and `lump-plan`). Added `discoverLoadableLumpNames/unit.test.ts`: a lump with `skipCommitAndPush` and `steps` beside a valid lump is skipped. The warning is exactly `lump "old": <one line, list order>; skipping`. Before the impl, the same config loaded (steps were stripped and `skipCommitAndPush` was accepted), so the test fails without the fix (reasoned from the old code, not run against `HEAD`).

### Checked and sound
- Processes, crashes, signals: the check is pure and in-process, on the one load path (`getJsConfigFromLumpName`), and writes nothing. Deleting the warn-once `Set` removes the only process-wide state.
- Single load path: every config load (`run`, `lump-plan`, `context-status`, `lump-status`, discovery, `runExecutor`, `resolveEffectiveDiscoveryBranch`) goes through `getJsConfigFromLumpName`, so no path skips the check.
- Git lock: without `skipCommitAndPush`, dedicated mode with a lock always gets `makeGatedGitFns` (`jsConfigToRunLumpInput/main.ts`, `gatedGitFns`). No commit or push leaves the lock.
- Messages: both match the spec strings byte for byte (unit and load tests assert the exact text). Check order is removed fields, then module paths, then `WORKFLOW_REQUIRED`.
- Never-checked cases: unknown keys, `lumpVariables` keys, string `baseBranch`, `command` and `contextListJson`, and the local `workspaceStrategy` (still a warning in `readProjectLocalConfig`).
- Production sources: no `resolveFnOrDefaultImport`, `FilePath` or `REMOVED_FIELD_MESSAGES`. `skipCommitAndPush` appears only in `REMOVED_IN_0_12`. No lump, template or recipe in this repo sets a module path or a removed field.
- Ambiguous, choice kept:
  - A removed key set to `null` counts as found ("not `undefined`", as the spec says).
  - `validateLumpJsConfigFields` keeps its now-unused `lumpName` / `localConfigFolderPath` inputs (the spec is silent; harmless).
  - A non-string, non-function value in a function field (`disabled: 1` in a `config.js`) still throws when called. This is unchanged from 0.11, where `resolveImportable` failed on it too, and is out of scope.
- Type acceptance (`defineConfig({ workflow: './workflow.ts' })` and `skipCommitAndPush` are type errors): checked at run time by A1 in `typedVariables.types.test.ts`.
