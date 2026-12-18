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

## Gap

- **Line counts.** `contextList.unit.test.ts` (+213 −163 against +70 −60) and `dynamicDiscoveryBranch` (+102 −34 against +40 −30) are larger because the old-field cases were rewritten onto a real repo and `sourcedContexts`. `fromPathTemplate` came in smaller (+271 against +380) because the custom-modifier cases were dropped. `defineHelpers.types.test.ts` (+179 against +110) and the CLI `defineConfig` type test (+53 against +20) are larger.
- **Unlisted files.** The diff adds the four stub modules, the core `helpers/index.ts` exports and `jsConfigToRunLumpInput/testing/testHelpers.ts`.
- **Fixtures not checked.** After the impl, any CLI fixture with only `workflow` and no sourcing field fails validation. The touched files no longer have one; other CLI suites were not checked. Run the full CLI suite in the impl stage.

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
