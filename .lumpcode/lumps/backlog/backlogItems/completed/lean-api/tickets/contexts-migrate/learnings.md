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

## impl stage

### Expected

`requirements.md` and `expect.yml`, with no `testPlan.md`:

- Move the recipes and kit to `ContextsFn` (`backlogGetContextListFn` becomes `backlogContexts` in `contexts.ts`).
- The `setup` and `lump-create` stubs write `async contexts({ files })` before `workflow`.
- Move the seven repo lumps to `contexts`. The template's `defineLump<V, RV, CV>` forwards `CV`.
- The install prompt's lump uses `contexts: fromPathTemplate(...)`.
- Make `contexts` required and add `CONTEXTS_REQUIRED`. The four old fields join `REMOVED_IN_0_12` and the three function fields leave `MODULE_PATH_FIELDS`.
- Delete the old types, the `define*` helpers and the legacy conversion in `jsConfigToRunLumpInput`.
- Unskip every test the testImpl stage skipped.

### Landed

The marker commit for this stage does not exist yet. These are working-tree changes.

- **CLI removal.**
  - `validateLumpJsConfigFields/main.ts`: the four `REMOVED_IN_0_12` entries and `CONTEXTS_REQUIRED`. `SOURCING_FIELD_REQUIRED`, the legacy field lists and the "not both" check are gone.
  - `jsConfigToRunLumpInput/main.ts`: `resolveContextsField` returns `CONTEXTS_REQUIRED` for an undefined `contexts`. `resolveLegacyContexts`, `parseContextListJsonValue`, `parseStaticContextList` and their imports are gone.
  - `types/LumpJsConfig.ts`: `contexts: Contexts<CV, V>` is required.
  - `types/index.ts` no longer exports the removed types.
  - Deleted `types/{GetContextListFn,ContextMatchFn,ContextOptionsFn}.ts`.
- **cli-types.** `src/types.ts` and `helpers/index.ts` drop the old exports. Deleted `helpers/define{GetContextListFn,ContextMatchFn,ContextOptionsFn}.ts`.
- **Scaffolds.**
  - `commands/setup/main.ts`: `contextsStubSource`.
  - `commands/lump-create/main.ts`: `workflowStubSource` writes a `contexts({ files })` that keeps `^src/[^/]+\.ts$`, with name `file.path.slice(4, -3)` and variable `FILE`.
- **Recipes and kit.**
  - `kit/{ephemeralContextListFn,folderBacklogContexts,ymlBacklogContexts}/main.ts` return `ContextsFn<JsonObject, V>`.
  - `recipes/backlog/getContextListFn.ts` became `contexts.ts` (`backlogContexts`); `backlog/main.ts` uses it.
  - `abstractionFinder/{finder,main}.ts` updated.
  - The `Omit` lists in `backlog/types.ts`, `abstractionBacklog/main.ts`, `abstractionFinder/main.ts` and `featureBacklog/types.ts` name `contexts`.
- **This repo.** The seven lumps rename `getContextListFn` to `contexts`; each was already written before `workflow`. `.lumpcode/templates/main.ts` gets `defineLump<V, RV, CV>`.
- **Website.** In `install-prompt.md`, the lump imports `fromPathTemplate` from `lumpcode` and uses `contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' })`. The instruction line says "one contexts source".
- **Tests unskipped.** Every `// contexts-migrate: unskip` marker is gone (10 files).

**Results:**
- `npm run build` and `npm run check-types` are clean.
- Test suites: CLI 1563 passed; CLI e2e 73 passed, 1 skipped; recipes 155; cli-utils 78; core 336 passed, 5 skipped.
- With a temporary shared-mode `local.json`, all 13 repo lumps are valid under `lump-plan --contexts`.
- The acceptance grep finds the four old names in no `packages/**/src` production file except `REMOVED_IN_0_12`, and in no `.lumpcode/` lump or template.

### Gap

- **`setup` stub filter.** `contextsStubSource` also skips paths under `.lumpcode/`. Without that, the ts stub matched its own `.lumpcode/lumps/<lump>/config.ts`, which the old `contextMatchFn` stub also did. The new `lump-plan` test expects `src` files only. This adds to "today's filter" in the requirements.
- **Test edits beyond unskipping.** Each was needed:
  - The two new `lump-plan` cases (`lump-create/unit.test.ts` and `setup/testing/jsTsStubs.unit.test.ts`) passed `{ json: true }` without `contexts: true`. A validate-depth plan has no `contexts` in its data, so they failed on `undefined`. Both now pass `{ contexts: true, json: true }`.
  - `src/utils/defineConfig/typedVariables.types.test.ts`, a CLI file the testImpl sweep missed, got `contexts: []` in its two `defineConfig` calls.
- **Line counts.**
  - `jsConfigToRunLumpInput/main.ts` is −192 against −110: the removed `contextListJson` parsers were longer than estimated.
  - `setup/main.ts` is +10/−7 against +10/−8, because of the extra filter line.
  - `.lumpcode/templates/main.ts` and the kit files are within a line or two.
- **Left for the `docs` ticket.** The old field names remain in `packages/apps/website/app/utils/site.ts` (landing-page snippets), `packages/apps/cli/DOCS/config/types.md`, the generated `website/public` docs and `packages/core/README.md`. None of these is in `packages/**/src` or this ticket's file list.

### Adjustments

- `backlog`, `bugfixes`, `qol` and `abstractionImplementer` load as valid but list 0 contexts. For `backlog` this follows from its items: `remove-cursor-preset` is `manual: true`, the other todo items are in progress or wait on `lean-api`, and `worker-leftovers` starts with a manual stage. The other three were not investigated.
- The `runWorkerSupervisor` crash-loop test failed once under full-suite load, then passed on the rerun. It is the same timing flake the testImpl stage recorded.

## Review

### Problems found

- **`installPromptDryRun` failed ("`fromPathTemplate` is not a function"), so impl's "passes" claim did not hold everywhere.**
  - Cause: a test-harness gap that this change exposed; the spec was not at fault. The test lives in the website package (`packages/apps/website/seo/`), so the CLI suite never runs it. Its scratch project links `@lumpcode/*` but not `lumpcode`, so the lump's `import … from 'lumpcode'` resolved through the ambient `LUMPCODE_LIBRARY_DIR`.
  - On this machine that variable points at another checkout (`~/lumpcode-cli`, built before `contexts`). That copy has `retryUntilGreen`, the only import before this change, but not `fromPathTemplate`. With the variable unset, as in CI, the import fails ("Cannot import lumpcode").
  - Fix: `linkPackages` also links this repo's `packages/apps/cli-meta` as the scratch's `node_modules/lumpcode`, so the project copy wins.
  - Verified: the website suite passes, 30 of 30, both with `LUMPCODE_LIBRARY_DIR` unset and with it pointing at the old checkout. Before the fix, both settings failed.

Re-run for this review: `npm run build` and `npm run check-types` clean; CLI 1563 passed (195 files); recipes, cli-utils and website green.

Observations, left as they are:
- **Old names outside `packages/**/src` (out of scope).** The root, `cli`, `cli-utils`, `cli-types` and `recipes` READMEs, `DOCS/`, `website/app/utils/site.ts`, `packages/core/README.md`, `.agents/memory/` and the published skill `.agents/skills/lumpcode/` (`SKILL.md`, `references/pick-a-shape.md` and the four `assets/lumps/*/config.ts`) still teach the removed fields. A lump copied from them now fails to load. The `docs` ticket's requirements (goals 2, 7 and 8) list every one of these places, so nothing was changed here.
- **`core/src/types/typedVariables.types.test.ts:176`** still omits `'getContextListFn'` from `RunLumpInput`. That `Omit` of a key that does not exist is harmless, and `core` is outside this ticket.
- **Recipe spread order (unchanged pattern).** `backlog/main.ts` spreads `...rest` after `contexts`; `abstractionFinder/main.ts` spreads it before. The `Omit<'contexts'>` blocks a TypeScript caller in both cases. Before this change, a JavaScript caller who passed `contexts` to `backlog` hit the "not both" check. Now that caller's `contexts` silently replaces the recipe's. TypeScript first makes this acceptable.

### Checked and sound

- **Crash, kill -9, timeout, signal:** the change touches config loading and types only. It adds no git, lock or process state, so no interleaving matters.
- **Every load path runs the removed-field check:** `jsConfigToRunLumpInput` is called only from `planLumpFromJsConfig`, `runLumpFromJsConfig`, `discoverBranch` and `runExecutor`. Each gets its config from `getJsConfigFromLumpName`, which calls `validateLumpJsConfigFields`, so an old field is named before `CONTEXTS_REQUIRED` (decision 15).
- **Worker discovery:** `discoverLoadableLumps` warns about and skips a lump that still has an old field, which is the intended 0.12 failure.
- **Grep acceptance:** the four names appear in `packages/**/src` production code only in `REMOVED_IN_0_12`, and in no `.lumpcode/` lump or template.
- **Repo lumps:** all seven write `contexts` before `workflow`, none reads `codeBasePaths`, and the template forwards `CV` (check-types covers `.lumpcode`).
- **Kit and recipes:** they return `ContextsFn<JsonObject, V>`, and `backlogContexts` passes `input.discoveryBranch` to `resolveItem` (tested).
- **Scaffolds:** both stubs keep only a type import, write `contexts` before `workflow`, and their `lump-plan` tests attack the filter with nested, other-suffix, root-level and `node_modules` files. The extra `.lumpcode/` filter in the `setup` stub fills a spec gap: without it, a ts stub lists its own `config.ts`. This is the right reading of "one context per matching source file".
- **lump-create stub regex:** `^src/[^/]+\.ts$` narrows the old `src/{NAME}.ts` match to top-level files, as the spec's `src/*.ts` asks. The stub derives context names as the old one did, so a dotted file name such as `foo.test.ts` is no new regression.
- **Tests:** they check behavior. Removed-field cases go through the load path, with and without `contexts` and for both `contextListJson` forms. `CONTEXTS_REQUIRED` is tested at both levels, and the type probe checks that `contexts` is required.
- **Scope:** nothing beyond `expect.yml` except the gaps already recorded (the stub filter, two test option fixes, `typedVariables.types.test.ts`).
