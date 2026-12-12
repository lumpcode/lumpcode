# Learnings

## Expected

`desc.yml`, `requirements.md` (ticket and umbrella) and `expect-test.yml` asked the `testImpl` stage for tests that fail only because the implementation is missing:

- Core: call → session layering with `options` per top-level key, no `lumpVariables` read in core, `agent.session` taking a `{ command }` object, and `model` / `extraArgs` / `options` on history prompt entries and the `start` event.
- CLI: `resolveAgentCallSettings` (call → session → lump level), `createCliAgent` with `options`, presets building today's descriptors from the new input, `resolveOutputDetail` / `liveStepOutput` reading `options`, and a custom `.lumpcode/commands` module that gets typed `options` and a `sessionId`.
- Type tests for `AgentCommandInput`, `AgentCommandFn<Options>`, `agent.session(module)` inference, `AgentCommandModule<Options>` and `defineCommand` / `defineCommandModule<Options>`.

There is no `testPlan.md`.

## Landed

Skipped tests, marker commit not created yet (working tree). Each future suite is a `describe.skip` / `it.skip` with an "Unskip; do not rewrite" comment.

- `packages/core/src/helpers/createWorkflowRuntime/unit.test.ts`: `makeCommand` records `model` / `extraArgs` / `options`. The old "layers prompt options lump, then session, then call" test is deleted. New skipped suite: call-over-session layering per top-level key, no `lumpVariables` fallback (`options: {}`), `{ command }` module as argument, as `options.command` and as the runtime default, history entry and `start` event fields, and `runAgentCall` forwarding `model` / `extraArgs` / `options`.
- `packages/core/src/types/AgentCommand.types.test.ts` (new): `JsonObject`, required `sessionId`, `AgentCommandFn<Options>` options, `PromptOptions` / `SessionOptions<Options>`, `agent.session` inference from a function, a module and `{ command: module }`, a rejected undeclared key, a tag giving `JsonObject`, and `agent.session<T>('tag')`.
- `packages/apps/cli/src/utils/resolveAgentCallSettings/{main,index}.ts`: a stub that throws `not implemented`, exported from `utils/index.ts`. Its input is `{ lumpVariables, session?, call? }` and it returns `{ model?, extraArgs?, options }`. `unit.test.ts` is new and skipped: lump mapping, precedence, per-key merge, empty options, and invalid `extraArgs` throwing.
- `packages/apps/cli/src/utils/createCliAgent/unit.test.ts`: the old layering test is deleted. Live argv assertions no longer depend on `stepVariables` (`toMatchObject`). A live test checks that every call gets a sessionId (setup, `createSession`, UUID, given). This already holds today. Skipped: layering with `options`, an `outputDetail`-only call keeping `agentPermissions`, and a `{ command }` module object.
- `packages/apps/cli/src/utils/jsConfigToRunLumpInput/testing/workflowAgentSessions.integration.test.ts`: a skipped case with `.lumpcode/commands/tiered.ts` that receives a sessionId and the layered `options` on three calls. It was confirmed to load and run today and to fail only on `options`.
- Presets:
  - `session.unit.test.ts` is rewritten. The live cases use the new input shape (given sessionId, `createSession`). Skipped: the full descriptor per preset from `model` / `extraArgs` / `options.permissions` (the expected argv was checked against today's presets fed the old input), `lumpVariables` ignored, `null` on a whitespace-only prompt, and `setup` returning `{ sessionId }`.
  - `extraArgs.unit.test.ts`: the baseline stays live; the `input.extraArgs` cases are skipped.
  - `presentOutput.unit.test.ts`: the factory start gets `options: {}`.
  - `resolvePresetExtraArgs.unit.test.ts` validates `{ extraArgs }` only (skipped).
  - `resolvePresetChatSession.unit.test.ts` is deleted.
- `ensurePresetCommandsInstalled/unit.test.ts`: `resolveAgentPermissions.js` becomes `resolvePresetExtraArgs.js`.
- `lumpTranscriptFilePath/resolveOutputDetail.unit.test.ts` and `liveStepOutput.unit.test.ts`: the `lumpVariables` / `stepVariables` cases are replaced by skipped `options` cases. The raw-chunk case is live with `options`.
- `packages/apps/cli/src/types/AgentCommandModule.types.test.ts` and `packages/apps/cli/cli-utils/src/defineCommandOptions.types.test.ts` (new, skipped): A4, D4, D6 and S1 in the `Options` shape.
- Typecheck exclusions for the three new type-test files: `packages/core/{vitest.config.ts,tsconfig.typecheck.json}`, `packages/apps/cli/{vitest.config.ts,tsconfig.typecheck.json}`, `packages/apps/cli/cli-utils/{vitest.config.ts,tsconfig.typecheck.json}`.

`npm run check-types` passes, and so do the core, CLI (with recipes and the bundle built) and cli-utils suites. Every skipped suite was run unskipped and fails on assertions or on the stub, not on load errors.

## Gap

- **Type tests are in new files.** Vitest typechecks `*.types.test.ts` even inside `describe.skip`, so a skipped case that uses a type that does not exist yet breaks the suite. The new cases therefore live in three new files that are excluded from the typecheck. Their header names the exclusions to remove at impl. Because of this:
  - `typedVariables.types.test.ts` (core and CLI), `defineHelpers.types.test.ts` and `defineHelpers.cli-types.types.test.ts` are unchanged.
  - Their old `CommandFn` / `CommandModule<V, SV>` cases (C2, the optional-sessionId case, the null cast, A4, D4, D6, the define part of S1) are still true today. Impl deletes them when the types change.
  - The new files are `packages/apps/cli/src/types/AgentCommandModule.types.test.ts` and `packages/apps/cli/cli-utils/src/defineCommandOptions.types.test.ts`. `expect-test.yml` did not list them.
- **No core type stubs.** The skipped type tests were checked against throwaway versions of the planned types, which were then deleted. The `Agent.session` overloads needed for `{ command: module }` inference include an `options.command` form.
- **"PromptOptions has no permissions" is not asserted.** It is an absence test, which `code-conventions/testing.md` forbids. `PromptOptions<Options>['options']` is asserted instead.
- **No `defineCommandModule` call in the integration fixture.** The module in a temp project uses `import type { AgentCommandModule } from 'lumpcode'` (erased by esbuild) instead of calling `defineCommandModule`, because a temp project cannot import `lumpcode` at runtime.
- **Unlisted production files.** `resolveAgentCallSettings/{main,index}.ts`, the `utils/index.ts` export and the six config files are not in `expect-test.yml`.
- **Line counts.** `createWorkflowRuntime/unit.test.ts` is +162/−35 (estimated +70/−30) because the new suite has its own setup. `session.unit.test.ts` is +134/−77 (estimated +50/−80) because it has a full expected argv per preset. `createCliAgent/unit.test.ts` is +115/−87 (estimated +45/−30). The other files are close to their estimates.
