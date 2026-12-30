# Learnings

## Expected
`desc.yml` (stages `testImpl`, `impl`), `requirements.md`, and `expect-test.yml` ask for skipped tests that pin how a succeeded prompt returns the agent's clean final answer in `AgentResult.output` through an optional `extractAnswer` hook. The hook sits on `AgentCommandSource` / `AgentCommandModule` and is implemented by all 7 presets. Raw `stdout + stderr` stays in history, chunks, and failed results. There is no `testPlan.md`. `expect-test.yml` lists five test files: core runtime (+120), the new preset extractor suite (+210), `createCliAgent` (+40), `jsConfigToRunLumpInput` general (+25), and the `AgentCommandModule` type test (+12).

## Landed
The marker commit for this stage does not exist yet. The working tree has these skipped tests:
- `packages/core/src/helpers/createWorkflowRuntime/unit.test.ts` (+102): an `answeringModule` helper, plus 4 `it.skip`:
  - `extractAnswer` gets unmixed `{ stdout: 'OUT', stderr: 'ERR' }` through `agent.prompt` and `agent.session(module, opts)` (this covers `defaultAgent` forwarding), while history and chunks stay raw.
  - It keeps `''` and falls back to raw output on `undefined`, a non-string, or a throw (which logs one warning).
  - It is not called for failed, timed-out, or skipped prompts.
  - The `createAgent` `runAgentCall` applies a passed `extractAnswer`.
- `packages/apps/cli/src/presets/commands/extractAnswer.unit.test.ts` (new, 215 lines, `describe.skip`): a per-preset table runs 4 cases for each of the 7 presets: a multi-tool turn gives `Final answer.` with stderr dropped; a tool-ending turn and a tool-only turn give `''`; plain text gives `undefined`; and repeated calls are stateless. Extra cases cover `result`/`final` primacy and fallbacks for claude-code (including string `message.content`), antigravity (last `step_index`), copilot (deltas only), and deepseek-harness, plus a check that output is not trimmed.
- `packages/apps/cli/src/utils/createCliAgent/unit.test.ts` (+25/−4): the `openAgent` stub now records `extractAnswer` from each `runAgentCall`. One `it.skip` checks forwarding from a tag-loaded module and from an inline module, and checks that a module without the hook passes none.
- `packages/apps/cli/src/utils/jsConfigToRunLumpInput/testing/general.unit.test.ts` (+32): a new `loadWorkflowCommandModule` describe. Its one `it.skip` loads a temp `.lumpcode/commands/answerer.js` and calls the `extractAnswer` it exports.
- `packages/apps/cli/src/types/AgentCommandModule.types.test.ts` (+18/−1): one `it.skip` uses the `semanticErrors` probe. It checks `extractAnswer?` on `AgentCommandModule`, the `ExtractAnswerFn` / `ExtractAnswerInput` re-exports from `@lumpcode/cli-types` (equal to core's), and that a non-string return is rejected.

To validate them, all new tests were run un-skipped against a throwaway implementation (core runtime, the 7 extractors, `parseNdjsonEvents`, CLI wiring, and types). They all passed, and that implementation was then reverted. No production files changed in this stage. `npm run lint` passes.

## Gap
- No throwing stubs were added for the preset `extractAnswer` exports or the core types. Vitest resolves a missing named ESM export to `undefined`, test files are excluded from `tsc`, and the type check goes through the in-memory probe, so the skipped suites load without stubs. Every file stayed within its `expect-test.yml` line estimate.

## Adjustments
- In core, `agent.session(module)` with no options argument reads the module object as options, so only `command` survives. The CLI's `readSessionArgs` does treat a lone module object as the module. The core test therefore uses `session(module, { label })`, like the existing core module-object test. `impl` only has to forward `extractAnswer` where `defaultAgent` already resolves an object module.
