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
