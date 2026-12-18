# Learnings

## testImpl stage

### Expected

`desc.yml`, `requirements.md`, `expect-test.yml` and `expect.yml` (no `testPlan.md`). Type tests only, skipped until impl, importing from the package root like an author does:

- `cli-utils/src/agentPromptOptions.types.test.ts` (new, ~160 lines). `defineConfig` with:
  - a preset tag (`agent` before or after `workflow`);
  - `agent.session()` / `session({ model })`;
  - explicit tags staying `JsonObject`;
  - a module or namespace;
  - no agent, `{ model }` alone, and a custom tag;
  - a template-shaped wrapper defaulting to `'claude-code'`, and the string-variable limit;
  - assignability.
- `src/types/AgentOptionsOf.types.test.ts` (new, ~45 lines): the mapping for every built-in tag, a module, a namespace, and `'my-agent'` / `string` / the wide type; `LumpAgentConfig<C>['options']`.
- `core/src/types/AgentCommand.types.test.ts` (+~50 lines):
  - `Agent<TierOptions>` on `prompt` / `session()` / `session({ model })`;
  - tags staying `JsonObject`;
  - modules still inferring;
  - bare `Agent`;
  - assignability both ways;
  - `WorkflowInput`'s `AO`.
- No runtime test.

### Landed

The marker commit for this stage does not exist yet. Working-tree changes, test files only:

- `packages/apps/cli/cli-utils/src/agentPromptOptions.types.test.ts` (new, 242 lines, 8 cases).
- `packages/apps/cli/src/types/AgentOptionsOf.types.test.ts` (new, 82 lines, 2 cases). Also checks that `AgentOptionsOf` is the same type from `lumpcode`, `@lumpcode/cli-types` and `@lumpcode/cli-utils`.
- `packages/core/src/types/AgentCommand.types.test.ts` (+98 / −1, 3 new cases; the one deletion is the vitest import line).

How the tests are built:
- Every new case is a runtime-compiled probe (the `semanticErrors` pattern from `LumpAgentConfig.types.test.ts` / `typedVariables.types.test.ts`), so the `*.types.test.ts` typecheck configs stay green before the impl.
- Negative cases are `@ts-expect-error` lines inside the probe. Before the impl they surface as "Unused '@ts-expect-error' directive".
- Each new block is a `describe.skip` marked `// agent-prompt-options: unskip in the impl stage.`

Checks run:
- **Before the impl (unskipped):** the 3 core cases, both `AgentOptionsOf` cases and 4 of 8 cli-utils cases fail: preset tag, module/namespace, wrapper, repo template. The other 4 cli-utils cases already pass and must still pass after the impl: explicit tag, no agent / custom tag, string-variable limit, assignability.
- **Against a throwaway prototype of the impl:** all 13 cases pass. The prototype was reverted.
- **With the tests skipped:** `npm run check-types` passes, the `tsc` typecheck configs of core and cli-utils pass, and the package tests pass (the new cases are skipped).
- **`packages/apps/cli/tsconfig.typecheck.json`:** shows 4 errors that are unrelated to this ticket, in `runWorkerSupervisor` / `startWorker` integration tests.

### Gap

- Line counts are above the estimates: cli-utils 242 vs 160, `AgentOptionsOf` 82 vs 45, core +98 vs +50. Each file carries its own ~30-line `semanticErrors` helper, and each probe repeats a workflow body per case.
- An extra case beyond `expect-test.yml` probes the real `.lumpcode/templates/main.ts`: a lump without `agent` gets Claude Code options. `npm run check-types` alone would not catch a template that stays untyped.

### Adjustments

The prototype showed two things the impl needs to know.

- **Agent overloads.** The old last overload (`options?: SessionOptions<Options> & { command?: string }`) has to be split:
  - `{ command?: undefined }` returns `AgentSession<DefaultOptions>`;
  - `{ command: string }` keeps the generic `JsonObject` default.

  With a single overload, `session({ command: 'codex' })` would take the default command's options.
- **Template.** `defineLump` calls `defineConfig<V, RV, CV>(…)` inside, which drops `C`. With `C = typeof COMMAND` and a `LumpJsConfig<V, RV, CV, C>` return type, the prototype returned the merged object cast to that type. The impl decides the final form.

## impl stage

### Expected

`requirements.md` and `expect.yml` (no `testPlan.md`). Types only, no runtime change:

- `AgentOptionsOf<C>`, new, the one command → options mapping, exported from `cli-types` and the `lumpcode` root. `LumpAgentConfig.options` becomes `Partial<AgentOptionsOf<C>>`.
- Core `Agent<Options>` types `prompt` and `session()` without a command. `WorkflowInput` / `WorkflowFn` get a last `AO`.
- `LumpJsConfig.workflow` is `WorkflowFn<V, RV, CV, AgentOptionsOf<C>>`.
- The template's `defineLump` gets `C extends LumpAgentCommand = typeof COMMAND`.
- Unskip the testImpl stage's tests.

### Landed

Working tree; the marker commit for this stage does not exist yet.

- `packages/core/src/types/Agent.ts` (+10 / −7): `Agent<Options extends JsonObject = JsonObject>`. The old last `session` overload is split in two: `{ command: string }` keeps a generic `TagOptions = JsonObject`, and `{ command?: undefined }` returns `AgentSession<Options>`. `prompt` takes `PromptOptions<Options>`.
- `packages/core/src/types/Workflow.ts` (+5 / −2): `AO` is the last parameter of `WorkflowInput` and `WorkflowFn`, and `agent` is `Agent<AO>`.
- `packages/apps/cli/src/types/AgentOptionsOf.ts` (new, 15 lines).
- `packages/apps/cli/src/types/LumpAgentConfig.ts` (+3 / −8): `LumpAgentOptions<C> = Partial<AgentOptionsOf<C>>`. The name stays exported.
- `packages/apps/cli/src/types/LumpJsConfig.ts` (+2 / −1), `src/types/index.ts` (+1), `cli-types/src/types.ts` (+1).
- `.lumpcode/templates/main.ts` (+5 / −2): adds the `C` parameter. The merged object is cast to `LumpJsConfig<V, RV, CV>` going into `defineConfig`, and the result is cast to `LumpJsConfig<V, RV, CV, C>` coming out.
- Tests: the three `describe.skip` blocks are unskipped, and one assertion changed in `packages/apps/cli/src/types/LumpAgentConfig.types.test.ts` (see Gap).

Checks: `npm run check-types` passes, with 0 errors. All 13 new cases pass. Package tests: core 350 passed (5 platform `skipIf`), cli-utils 74, recipes 157, cli 1620 passed.

### Gap

- **Test file outside the expectation.** `LumpAgentConfig.types.test.ts` (agent-config's) asserted that custom-tag `options` extend `JsonObject`. Under this ticket's contract they are `Partial<JsonObject>`, whose index values include `undefined`, and the new `AgentOptionsOf` test asserts exactly `Partial<JsonObject> | undefined`. The two tests cannot both hold, so the old line now checks `Equal<Options, Partial<JsonObject>>`.
- **Preset branch of `AgentOptionsOf`.** The preset branch is `PresetOptionsByTag[C & keyof PresetOptionsByTag] extends infer O extends JsonObject ? O : JsonObject`, not the plain `PresetOptionsByTag[C]`. With a generic `C`, TypeScript could not prove the plain indexed access is a `JsonObject`, so `WorkflowFn`'s `AO` constraint failed (`Extract<…, JsonObject>` did not help either). The module branch also uses `infer O extends JsonObject`. For a concrete `C`, both resolve to the same types as before.
- Line counts are close to the estimates. The template is +5 / −2 against +3 / −2 (import line and comment), and `AgentOptionsOf.ts` is 15 lines against 20.

## Review

### Problems found

- **`agent.session({ command })` with a `string | undefined` command stopped type-checking.** This affected every `Agent`, typed or bare. Splitting the old last overload left `{ command: string }` and `{ command?: undefined }`, and neither accepts `string | undefined`. So a kit helper that takes `agent: Agent` and forwards an optional `command` failed with "No overload matches this call". That breaks requirements goal 2 ("explicit commands keep today's rule") and goal 3 (kit helpers that take `Agent` keep working).
  - Cause: implementation error. The overload split was a testImpl adjustment, and no test covered a possibly undefined command.
  - Fix: `packages/core/src/types/Agent.ts`. The tag overload now takes `{ command: string | undefined }`. The key stays required, so `session({ options })` without a `command` key still resolves to the typed default overload and rejects undeclared keys.
  - Test: a new case in `packages/core/src/types/AgentCommand.types.test.ts` ("an options.command that may be undefined…"). It covers a bare and a typed `Agent`, and checks that the default overload still rejects `{ options: { effort } }`. It fails against the pre-fix `Agent.ts` and passes after the fix.
  - Accepted side effect: a literal `session({ command: undefined, … })` now hits the tag overload and gets `JsonObject` instead of the default options. Nobody writes that, and the result is loose, not wrong.

### Checked and sound

- Crash, kill -9, timeout, signal, other processes: not applicable. The change is types only, and `git diff HEAD` touches no runtime code.
- Existing code against the new rule: no caller in `packages/recipes/src` or `packages/apps/cli/src` passes an optional `command` to `session` or depends on the old `LumpAgentOptions` shape. Recipes keep `WorkflowFn` with the default `AO`. `npm run check-types` (`.lumpcode` included) is clean.
- Test coverage: every acceptance criterion has a compiled probe with `@ts-expect-error` negatives. Those probes test type behavior (what compiles and what doesn't), not the code's shape. The one uncovered guarantee is the regression above.
- `AgentOptionsOf`: it matches on `{ command: AgentCommandFn<infer O> }` (namespaces included) and not on `AgentCommandModule`, as goal 1 asks. The `infer O extends JsonObject` form on the preset branch is needed for a generic `C`.
- Spec silent on custom-tag `options`: they are now `Partial<JsonObject>`, which follows directly from goal 1's `Partial<AgentOptionsOf<C>>`. Changing agent-config's assertion was the consistent choice.
- Spec silent on a union `C` (for example a template `COMMAND` that is `'claude-code' | 'codex'`): the default options become the union of both presets' options. That is loose but never rejects valid options. Accepted, not tested.
- Template: the two casts around `defineConfig<V, RV, CV>` are needed, because a generic `C` cannot be proved to give a `JsonObject`-typed workflow. The probe of the real `.lumpcode/templates/main.ts` checks the result's type, and `check-types` covers every lump that wraps a recipe in it.
- Scope: nothing is missing and nothing extra was added. The stale `Agent` / `WorkflowInput` listings in `DOCS/config/types.md` and `DOCS/author/agents.md` belong to the `docs` ticket (priority 32).
- Runs after the fix: `npm run check-types` passes. Tests pass for core (352, 5 skipped), cli-utils (74), recipes (157) and the cli `src/types` folder (36). The full cli suite was not rerun, because the fix touches one core type.
