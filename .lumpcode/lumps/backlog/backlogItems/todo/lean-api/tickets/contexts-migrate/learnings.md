# Learnings

## testImpl stage

### Expected

`desc.yml`, `requirements.md` and `expect-test.yml` (no `testPlan.md`). Tests come first and stay skipped until impl:

- Cover the four `REMOVED_IN_0_12` entries (`getContextListFn`, `contextMatchFn`, `contextListJson`, `contextOptionsFn`) in one message, and `CONTEXTS_REQUIRED`.
- A lump with an old field and no `contexts` fails at the removed-field check, which names the field.
- Turn the old-field cases of `contextList.unit.test.ts` into removed-field cases.
- The `setup` stub (`contextsStubSource`) and the `lump-create` stub write `contexts({ files })` before `workflow`, and plan one context per matching file.
- Recipe and kit tests call `contexts` with a `ContextsInput`.
- Mechanically move every test and generated fixture from the old fields to `contexts`.
- Delete the four `my-lump` module fixtures.
- In the type tests, drop A5, G1t/G2t and D8's `contextOptions`. New: `defineConfig` without `contexts` is a type error.

### Landed

The marker commit for this stage does not exist yet. These are working-tree changes, test files only, with no production code changed.

**Skipped (`// contexts-migrate: unskip in the impl stage.`).** Each was checked red when unskipped.
- `validateLumpJsConfigFields/unit.test.ts`:
  - the four entries, contiguous and after `postSetupWorkspaceCommand`;
  - one line naming all four;
  - `CONTEXTS_REQUIRED` with its exact text;
  - each old field, with or without `contexts`, fails at the removed-field check;
  - mixed with `steps`;
  - the three function fields are out of `MODULE_PATH_FIELDS`.

  `CONTEXTS_REQUIRED` is read through the module namespace.
- `jsConfigToRunLumpInput/testing/contextList.unit.test.ts`: `CONTEXTS_REQUIRED` from `jsConfigToRunLumpInput`, and one removed-field case per field (and per `contextListJson` form) through `validateLumpJsConfigFields` followed by `jsConfigToRunLumpInput` (the load path).
- `commands/setup/testing/jsTsStubs.unit.test.ts`:
  - the js/ts stub and suffix cases are rewritten to `contexts`;
  - new `describe('setup contextsStubSource')`: the ts stub typechecks with `lumpcode` mapped to the cli-utils sources, and `lump-plan` for ts and js lists `src-a` and `src-b` only (no `src/c.js`, no `node_modules`).
- `commands/lump-create/unit.test.ts`: for ts and js, the stub has `async contexts({ files })` before `workflow` and no `contextListJson`, and `lump-plan` lists exactly `src/a.ts`.
- `cli-utils/src/defineHelpers.types.test.ts`: a runtime-compiled probe where `defineConfig` or `LumpJsConfig` without `contexts` is a type error.
- Recipes (`backlog`, `abstractionFinder`, `abstractionBacklog`, `featureBacklog` main and stages): cases that call `config.contexts` with a `ContextsInput`. Backlog asserts that `discoveryBranch: 'dev'` reaches `resolveItem`.

**Deleted, because they test removed code or would become false:**
- the old-field sourcing cases and the `contextListJson` resolve-error cases in `contextList.unit.test.ts`;
- the "Either contexts, …" and "not both" cases;
- A5;
- G1t/G2t;
- the `getContextListFn` / `contextMatchFn` parts of D7 and D8's `contextOptions`;
- `__fixtures__/local-config/lumps/my-lump/{getContextList.ts,getContextList.js,contextMatch.ts,contextOptions.ts}`.

**Live mechanical moves to `contexts`, green today:**
- The jsConfigToRunLumpInput suites. `testHelpers.makeConfig` defaults to `contexts: stubContexts`. `dynamicDiscoveryBranch` B4 to B11 use a list, a function, `matchFiles` (B8) or `fromPathTemplate` (B9, B10). B7 is dropped as a duplicate of B12.
- `tsHooks`, `workflowConfig`, `workflowAgentSessions` and `resume.unit.test.ts`.
- Every file in the expect-test "CLI: mechanical fixture moves" list, plus `installPromptDryRun.unit.test.ts`.
- `folderBacklogContexts/unit.test.ts`, which stays live through a `ContextsInput` helper.

**Results:** CLI 1542 passed and 21 skipped. Recipes 143 passed and 12 skipped. cli-utils 76 passed and 2 skipped. CLI e2e green. `npm run check-types` clean.

### Gap

- Also deleted `__fixtures__/local-config/contextList.json` and `staticContextList.json`. They became unused once the `contextListJson` file cases went. `expect-test.yml` did not list them.
- Files not in `expect-test.yml` got `contexts: []` added so they keep compiling once `contexts` is required:
  - `cli-utils/src/defineHelpers.cli-types.types.test.ts`
  - `cli-utils/src/presets/presetVariables.types.test.ts`
  - `src/types/AgentCommandModule.types.test.ts`
  - `typedVariables.types.test.ts` (A1, A6, postTeardown, and the A1 `branch` probe)
  - the `defineHelpers.types.test.ts` D1, D9 and D10 configs
- The e2e harness `createE2eAgentCommandModule.ts` now holds `ROOT_MD_CONTEXTS_SOURCE`, one context per root `.md` file, as the default `contexts`. A literal README list broke RUN-S10, whose project also has `OTHER.md`.
- P2's `./contexts.ts` import landed in `planLumpFromJsConfig/unit.test.ts`, the file that holds P2. `commands/lump-plan/unit.test.ts` only had list swaps.
- Until impl, the workflow runs of `featureBacklog` (main integration and stages, skipped whole), `backlog`, `abstractionFinder` and `abstractionBacklog` have no live coverage, because they need `config.contexts`, which the recipes do not set yet.
- Line counts are close to the estimates, except `jsTsStubs.unit.test.ts` (+130 / −38 against +20 / −20) and `lump-create/unit.test.ts` (+36 against +12). Both grew from the real `lump-plan` / typecheck cases.

### Adjustments

- To find every test config that breaks once `contexts` is required, this stage temporarily made `LumpJsConfig.contexts` required, ran `check-types` and the runtime type probes, fixed the test files that failed, and reverted the type. The impl stage should hit no type errors in tests from that change.
- `CONTEXTS_REQUIRED` is asserted at two levels: `validateLumpJsConfigFields`, and `jsConfigToRunLumpInput`, which today returns `SOURCING_FIELD_REQUIRED` on its own. The removed-field check runs only in `validateLumpJsConfigFields`, which `getJsConfigFromLumpName` calls. So the removed-field cases in `contextList.unit.test.ts` go through both.
- One verification run failed on `runWorkerSupervisor/integration.test.ts` ("a crash-looping orchestrator comes back…", 4 launches instead of 5). That test is timing-based and was not touched here. It passed 3 of 3 runs on its own, and the whole verification (build, check-types, CLI tests, e2e) then passed with no change. It is flaky under full-suite load.
- Pre-existing and unrelated: `defineHelpers.cli-types.types.test.ts` S2 fails when run from the repo root with `npx vitest` (`expect` is not imported). It passes under `npm run test -w=@lumpcode/cli-utils`.
