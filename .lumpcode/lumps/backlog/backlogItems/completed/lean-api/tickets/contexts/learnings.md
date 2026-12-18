# Learnings

## Expected

### testImpl stage

`desc.yml` (priority 27, sub-ticket of `lean-api`, depends on `workflow-once`) and `requirements.md` (parent decisions 1 to 5 and 7):

- `contexts`, the one sourcing field: a literal `Context[]` or a function of `{ projectRoot, discoveryBranch, lumpVariables, files, trigger }`.
- Sourcing goes through one core path. `sourceContexts` has a lazy, cached `files()`; a git failure rejects with `Failed to get code base paths: <reason>`; an author throw propagates. `validateContexts` replaces `validateContextListNames` and owns the messages listed in requirements goal 4.
- `RunLumpInput.contexts` and `discoveryBranch` (omitted: `baseBranch`).
- In the CLI, `contexts` passes field validation (none of the sourcing fields set, both set, wrong kind, module path). `resolveLegacyContexts` turns the old fields into a `contexts` function.
- Kit helpers `matchFiles` and `fromPathTemplate`.
- `CV` flows through the types, and both `defineConfig` copies drop `NoInfer`.

`expect-test.yml` lists 21 files:

- **Core:** new `sourceContexts` (+130) and `validateContexts` (+110) tests. The `validateContextListNames` test is deleted. `getToDoContextList`, `runLump`, `runLump` workflow and the core type tests are rewritten.
- **CLI:** the `jsConfigToRunLumpInput` testing files, `validateLumpJsConfigFields` (+40), `planLumpFromJsConfig` (+45), `discoverBranch` integration, `lump-plan` `authoringPackages`, `matchFiles` (+90) and `fromPathTemplate` (+380, moved from `makeGetContextListFnFromTemplate`, −397).
- **Types and reuse:** `defineHelpers.types.test.ts` (+110), the CLI `defineConfig` type test (+20) and the `getJsConfigFromLumpName` reuse loader test (+35).

The item has no `testPlan.md`, and this stage does not create one.

### impl stage

`requirements.md` goals 1 to 9 and `expect.yml` (32 files):

- **Core:** `types/Contexts.ts`, `sourceContexts`, `validateContexts`, `RunLumpInput.contexts` and `discoveryBranch`, and `CV` on `Context`, `WorkflowInput` and `WorkflowFn`.
- **CLI:** `resolveContextsField` and `resolveLegacyContexts` in `jsConfigToRunLumpInput`; the field checks in `validateLumpJsConfigFields`; `planLumpFromJsConfig` and `discoverBranch` read `contexts`.
- **Kit helpers:** `matchFiles` and `fromPathTemplate`, which replace `makeGetContextListFnFromTemplate` and are exported from `cli-utils`.
- **Types:** both `defineConfig` copies infer without `NoInfer`.

Every test skipped in the testImpl stage is to be unskipped.

## Landed

### testImpl stage (no marker commit yet; working tree)

Every new suite or case is `describe.skip` / `it.skip`, marked `// contexts: unskip in the impl stage.`

**Stubs** (throw `not implemented`):

- core `helpers/sourceContexts/{index,main}.ts` and `helpers/validateContexts/{index,main}.ts`, exported from `helpers/index.ts`.
- CLI `utils/matchFiles/{index,main}.ts` and `utils/fromPathTemplate/{index,main}.ts`. These use a local input type and are not exported from `cli-utils` yet.

**Core**:

- `sourceContexts/unit.test.ts` (+170): a literal list, a function, no `files()` means no scan outside git, `files()` outside git rejects, two `files()` calls share one scan, a new evaluation rescans, the input fields, and an author throw.
- `validateContexts/unit.test.ts` (+131): every message in requirements goal 4, nested JSON, and an `undefined` key dropped.
- `validateContextListNames/unit.test.ts` deleted (−34).
- `getToDoContextList/unit.test.ts` (+86 −22), `runLump/unit.test.ts` (+116 −17) and `runLump/workflow.unit.test.ts` (+10 −7).
- `types/typedVariables.types.test.ts` (+53 −27): C10, G3t and G5t are replaced by one skipped `ContextsInput` probe. A new skipped probe covers `Contexts<CV, LV>`, `WorkflowInput<V, CV>` and JSON-only variables.

**CLI**:

- `jsConfigToRunLumpInput/testing/contextList.unit.test.ts` (+213 −163), `dynamicDiscoveryBranch.unit.test.ts` (+102 −34), `general.unit.test.ts` (+8 −1) and `testHelpers.ts` (+38 −3). `testHelpers.ts` adds `sourcedContexts`, which reads `RunLumpInput.contexts` through `sourceContexts`, and `makeGitProject`.
- `validateLumpJsConfigFields/unit.test.ts` (+65 −8), `planLumpFromJsConfig/unit.test.ts` (+86 −2), `discoverBranch/integration.test.ts` (+15) and `lump-plan/authoringPackages.unit.test.ts` (+48 −1).
- `matchFiles/unit.test.ts` (+117) and `fromPathTemplate/unit.test.ts` (+271). The template test is moved from `makeGetContextListFnFromTemplate/unit.test.ts` (−397); that helper's `main.ts` stays for the impl to delete.

**Types and reuse**:

- `cli-utils/src/defineHelpers.types.test.ts` (+179 −1) and `utils/defineConfig/typedVariables.types.test.ts` (+53 −1).
- `getJsConfigFromLumpName/unit.test.ts` (+29, live: the reuse spread loads today).

**Results**: `npm run check-types` passes. Core: 298 passed, 43 skipped. Touched CLI suites: 184 passed, 56 skipped. `cli-utils`: 68 passed, 10 skipped.

### impl stage (no marker commit yet; working tree)

Every `// contexts: unskip in the impl stage.` suite and case is unskipped.

**Core**:

- `types/Contexts.ts` is new (+36). It holds `LumpTrigger`, `ContextsInput<LV>` (`files: () => Promise<CodeBasePath[]>`), `ContextsFn<CV, LV>` and `Contexts<CV, LV>`.
- `types/GetContextListFn.ts` is deleted (−19).
- `Context<V extends JsonObject = JsonObject>` (+7 −3). `WorkflowInput<V, CV>` and `WorkflowFn<V, RV, CV>` (+7 −3). `types/index.ts` exports `Contexts`.
- `helpers/sourceContexts/main.ts` (+36 −11):
  - `files()` caches the `getCodeBasePaths` promise.
  - A git failure throws the exported `CodeBasePathsError` (`Failed to get code base paths: <reason>`).
  - An author throw propagates.
- `helpers/validateContexts/main.ts` (+106 −6): goal 4's messages. Non-JSON values are copied out with their path; `undefined` keys are dropped.
- `helpers/validateContextListNames/` is deleted (−33). `helpers/index.ts` drops it.
- `getToDoContextList/main.ts` (+23 −22): `contexts` and `discoveryBranch` (omitted: `baseBranch`) through `sourceContexts`. It turns a `CodeBasePathsError` into a failure and rethrows other errors.
- `usages/runLump/main.ts` (+16 −8): `RunLumpInput<V, RV, CV>` with `contexts` and `discoveryBranch?`.

**CLI**:

- `types/LumpJsConfig.ts` (+10 −3): `LumpJsConfig<V, RV, CV>` with `contexts?: Contexts<CV, V>` and `workflow: WorkflowFn<V, RV, CV>`. Core `contexts` and `discoveryBranch` are omitted from the mapped part.
- `types/GetContextListFn.ts` (+5 −2) defines `GetContextListFnOutput`.
- New `types/ContextsKitFn.ts` (+11), exported from `types/index.ts` and `cli-types`.
- `jsConfigToRunLumpInput/main.ts` (+76 −100):
  - `resolveContextsField` and `resolveLegacyContexts`.
  - `memoizeContextsFn` caches the author call per `RunLumpInput` and does not keep a rejection.
  - `RunLumpInput` gets `contexts` and `discoveryBranch: concreteDiscovery`.
  - The raw list for a `baseBranch` function comes from `sourceContexts`; any throw there becomes a failure.
  - It still fails with the `Either contexts, …` message when no sourcing field is set.
- `validateLumpJsConfigFields/main.ts` (+20 −1): `SOURCING_FIELD_REQUIRED` and the not-both check (order `getContextListFn`, `contextMatchFn`, `contextListJson`). It also checks the kind of `contexts`, and `contexts` is in `MODULE_PATH_FIELDS`.
- `planLumpFromJsConfig/main.ts` (+18 −12): sources through `sourceContexts` and passes `contexts` and `discoveryBranch` to `getToDoContextList`. A scan failure or author throw becomes a failure. `discoverBranch/main.ts` (+2 −1).
- `matchFiles/main.ts` (+35 −16) and `fromPathTemplate/main.ts` (+92 −17) replace the stubs. `makeGetContextListFnFromTemplate/` is deleted (−109). `utils/index.ts` exports both.
- Both `defineConfig` copies (+12 −2, +10 −2). `cli-types/src/types.ts` (+6 −1) and `cli-utils/src/utils.ts` (+2).

**Tests touched beyond unskipping**:

- Core: the `getContextListFn` halves of `listed(...)`, the scan-error case and the trigger case are dropped. `typedVariables.types.test.ts` C5, C7 and C8 use `contexts: () => []`.
- CLI: `defineHelpers.types.test.ts` D9 and the CLI `defineConfig` type test's "untyped defineConfig remains assignable" (see Gap).
- Recipes: `featureBacklog/main.integration.test.ts` passes `contexts` to `runLump` instead of `getContextListFn` (+6 −1).

**Results**:

- `npm run check-types` passes, `.lumpcode` lumps included.
- Core: 336 passed, 5 skipped (platform-only).
- CLI: 1566 passed. One failure (D9's CLI twin) was fixed after the run; its suite was re-run (8 passed).
- `cli-utils`: 78 passed. Recipes: 154 passed.
- CLI E2E (`test:e2e:ci`) was not run, and no repo lump was run with `lump-plan`.

## Gap

- **Line counts.** `contextList.unit.test.ts` (+213 −163 against +70 −60) and `dynamicDiscoveryBranch` (+102 −34 against +40 −30) are larger because the old-field cases were rewritten onto a real repo and `sourcedContexts`. `fromPathTemplate` came in smaller (+271 against +380) because the custom-modifier cases were dropped. `defineHelpers.types.test.ts` (+179 against +110) and the CLI `defineConfig` type test (+53 against +20) are larger.
- **Unlisted files.** The diff adds the four stub modules, the core `helpers/index.ts` exports and `jsConfigToRunLumpInput/testing/testHelpers.ts`.
- **Fixtures not checked.** After the impl, any CLI fixture with only `workflow` and no sourcing field fails validation. The touched files no longer have one; other CLI suites were not checked. Run the full CLI suite in the impl stage.

### impl stage

- **D9 changed.** Two type tests asserted that an untyped `defineConfig({ lumpVariables: { anything: 1 }, … })` matches bare `LumpJsConfig`. Once `V` is inferred, `V`-typed function fields make it not assignable. That is the `NoInfer` behaviour goal 8 removes. Both now assert `toExtend<LumpJsConfig<{ anything: number }>>`.
- **`defineConfig` has a fourth type parameter `L`.** It is inferred from `lumpVariables` and defaults to `V | undefined`. When the config sets `lumpVariables`, the return type is `LumpJsConfig<V, RV, CV> & { lumpVariables: V }`. With explicit generics or no `lumpVariables`, it is exactly `LumpJsConfig<V, RV, CV>`. This is the fallback the testImpl stage foresaw: without it, `{ ...base.lumpVariables }` has optional keys and the reuse probe fails.
- **Kit helpers return `ContextsKitFn<CV, LV>`** (`ContextsFn<CV, LV> & { readonly kit?: true }`), from a new unlisted `src/types/ContextsKitFn.ts`.
- **Unlisted files.** `types/ContextsKitFn.ts`, `types/index.ts` and the recipes `featureBacklog` integration test.
- **Line counts.** `validateContexts` (+106 against +90) is larger because it returns a JSON copy. `jsConfigToRunLumpInput` (+76 −100 against +60 −90) keeps the `Either …` failure and adds the memo helper. The others are within a few lines.

## Adjustments

- **Old core sourcing cases stay live.** Each rewritten core case passes both inputs through a `listed(list)` helper: `{ contexts, getContextListFn }`. The case passes today, and after the impl only `contexts` is read, so it passes without a rewrite. The impl may drop the `getContextListFn` half. The scan-error and trigger cases use the same trick: one function serves both fields, and the scan-error function calls `files()`.
- **Old-contract cases that cannot pass both ways** were rewritten to the new contract and skipped: CLI cases that called `runLumpInput.getContextListFn`, B6 to B10, and the core C10 / G3t / G5t type cases.
- **`cli-utils` type-checks `packages/core/src/usages/runLump/unit.test.ts`.** Its exclude does not match a file named plain `unit.test.ts`. So the skipped `runLump` case builds its input `as unknown as Parameters<typeof runLump>[0]`.
- **Message wording the requirements leave open:**
  - `got <kind>` is `typeof` (`object`, `undefined`, `number`, `boolean`). For a non-JSON variable, the tests assert only the `Context "<name>": variables.<dotted path> is not a JSON value (got ` prefix.
  - `options.*` messages are asserted by prefix only.
  - "The first old field found" in `Set contexts or <field>, not both.` follows the order `getContextListFn`, `contextMatchFn`, `contextListJson`.
- **A live plan fixture changed.** It produced the context name `branch-feature/a`, which `validateContexts` would reject. It now yields `branch-feature-a`.
- **Inline `contexts` functions in the type probes take a `{ files }` parameter.** A function with no parameters is inferred before `workflow` wherever it sits, so the after-`workflow` `JsonObject` case would prove nothing without one.
- **The reuse spread type probe may fail after the impl.** `base.lumpVariables` is `V | undefined`. If the probe fails, the impl's `defineConfig` has to keep `lumpVariables` required in its return type.

### impl stage

- **The scan error is a failure; an author throw is not.** `sourceContexts` throws `CodeBasePathsError` from `files()`. `getToDoContextList` turns only that error into a failure and rethrows author errors, so `runLump`'s behaviour on an author throw is unchanged. `jsConfigToRunLumpInput` (the `baseBranch` function path) and `planLumpFromJsConfig` return any throw as a failure, as they did for a failed scan.
- **Why `ContextsKitFn`.** TypeScript's first inference pass over `defineConfig({ contexts: helper(…), workflow: async ({ context }) => … })` skips any generic call whose return type is a function type (`isGenericFunctionReturningFunction`). `workflow` then fixes `CV` before the helper is inferred, so `context.variables` becomes `JsonObject`. An intersection type is not a function type there, so the helper is inferred in that pass. A kit helper in `@lumpcode/recipes` needs the same return type.
- **Tried and dropped for the reuse spread:** making `workflow` and `ContextsFn` bivariant (method syntax), and `NoInfer<V>` in the `LumpJsConfig` function fields. With `NoInfer`, a wrongly typed key is reported on the whole argument, not on the `lumpVariables` line. Core `ContextsFn` stays a plain function type.
- **`got <kind>`** in a variable message is the constructor name for class instances (`Date`, `Map`, `Point`), `NaN` / `Infinity` for those numbers, else `typeof`. The not-an-array message keeps `typeof`.

## Review

### Problems found

- **`contexts` with `contextOptionsFn` passed and the options were silently dropped.** Cause: ambiguous spec. Goal 5 says `contexts` "with an old sourcing field" fails, but lists only `getContextListFn`, `contextMatchFn`, `contextListJson`; the problem statement counts `contextOptionsFn` as the fourth sourcing field. `resolveContextsField` never reads `contextOptionsFn`, so a lump that set both got no options and no message. Fix: `validateLumpJsConfigFields/main.ts` checks conflicts against `CONFLICTS_WITH_CONTEXTS` (the three fields, then `contextOptionsFn`): `Set contexts or contextOptionsFn, not both.` The "needs a sourcing field" check still uses the three fields only, so `contextOptionsFn` alone still fails with `SOURCING_FIELD_REQUIRED`. Test: `validateLumpJsConfigFields/unit.test.ts` "fails contexts with contextOptionsFn" (failed before the fix).
- **Test added, no fix:** `contextList.unit.test.ts` "does not keep a throw in the memo". The memo's comment promises that a rejection is not cached (the old `cachedRawContexts` behaved the same way), but no test checked it. It passes.

### Checked and sound

- **Crash, kill -9, timeout, signal.** Sourcing is a read. `files()` runs `git ls-files`, which takes no lock, and nothing is written, so a crash leaves nothing to recover. Neither the spec nor the old `getContextListFn` puts a timeout or an `AbortSignal` on `contexts`.
- **Interleavings in one process.** `planLumpFromJsConfig` sources twice (`sourceContexts`, then `getToDoContextList`), and the `baseBranch` function path also sources before `runLump`. The CLI memo (`jsConfigToRunLumpInput/main.ts` `memoizeContextsFn`) gives every pass the result of one author call, and concurrent callers share one promise. Each `sourceContexts` call builds its own `files()` cache (`sourceContexts/main.ts:31-38`), so a new evaluation scans again (tested).
- **Error routing.** `CodeBasePathsError` comes from the same core copy as `getToDoContextList`, so the `instanceof` check holds inside the ncc bundle. An author throw still propagates from `runLump`. The plan and the `baseBranch` path turn it into a failure; that was a choice the spec left open, and it matches how they report a failed scan.
- **Rules applied to code the change did not touch.**
  - `getCodeBasePaths` is now called only from `sourceContexts`, plus `setup/main.ts:647`, which picks a scaffold suffix and does not source contexts.
  - Context validation exists only in `validateContexts`. `recipes` `validateBaseBacklogItem` checks item names, not the sourced list.
  - `validateLumpJsConfigFields` has one caller (`getJsConfigFromLumpName`), so every load path (`lump-plan`, `run`, the worker) applies the field checks.
  - TS lumps load through transpile and `import` in the same realm, so `isPlainObject`'s `Object.prototype` check accepts lump-built objects.
- **Old fields through `validateContexts`.** Every repo lump (13) passes `lump-plan <lump> --contexts --json` with the built CLI. The counts match the `dev` CLI on the same tree: backlog 0, qol 0, bugfixes 0, docs 6. Backlog's `dependsOnContexts: undefined` is accepted.
- **`matchFiles` merge.** The rule is the same as the deleted `createGetContextListFromMatchFn`: variables merge in the same order, `options` merge only when present, and the first match fixes the order.
- **Test coverage of each guarantee.**
  - No `files()` call means no scan: a projectRoot outside git succeeds (core and plan).
  - Two calls make one scan: a file added between the calls is absent.
  - The memo: one call, a new call for a new `RunLumpInput`, and a throw not kept.
  - Every message in goal 4, `discoveryBranch` and `trigger` reaching the function, inference (type tests), and the reuse spread (loader test).
- **Spec silences and the choices made.**
  - The not-array `got <kind>` is `typeof` (`null` gives `object`).
  - In a variables message, `got <kind>` is the class name or `NaN` / `Infinity`.
  - A literal `contexts` list is not memoized; it has no author call to save.
  - `defineConfig`'s fourth parameter `L` is the fallback the testImpl stage foresaw, so the reuse spread keeps `lumpVariables` required.
  - `ContextsKitFn` is needed for inference (see impl Adjustments).
- **Scope.** Nothing the spec asks for is missing. The extras are `ContextsKitFn` (exported), `CodeBasePathsError` (exported from core) and the recipes integration test; each is needed by the change.
- **Pre-existing, not fixed (the spec keeps the rules unchanged).** The `fromPathTemplate` sort comparator `(a, b) => a.name.localeCompare(b.name) ? 1 : -1` is inconsistent: it never returns a negative value for `a < b`. It was copied as is from `makeGetContextListFnFromTemplate`. Worth a `qol` ticket.
- **Results after the review.**
  - `npm run check-types` passes.
  - Core 336 passed, 5 skipped. CLI 1567 passed. `cli-utils` 78 passed. Recipes 154 passed.
  - CLI E2E was not run.
