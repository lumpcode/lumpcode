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

## Expected (impl)
`requirements.md` and `expect.yml` ask for these changes:
- Keep `stdout` / `stderr` on `ProcessOutcome`.
- Add `ExtractAnswerInput` / `ExtractAnswerFn` and an optional `extractAnswer` on `AgentCommandSource`, `CreateAgentInput['runAgentCall']`, and `AgentCommandModule` (re-exported from `@lumpcode/cli-types`).
- Move `runAgentCall` out of `createWorkflowRuntime/main.ts` into `runAgentCall.ts` (`createRunAgentCall`). It calls `extractAnswer` defensively, only on succeeded non-skipped calls.
- Forward `extractAnswer` through `defaultAgent`, `loadCommandModule`, and `createCliAgent`.
- Add one shared `parseNdjsonEvents` in `presentNdjson.js` and an `extractAnswer` on each of the 7 presets.
- Update the 3 doc pages and unskip the testImpl tests.

## Landed (impl)
The marker commit for this stage does not exist yet. The working tree changes these files:
- Core:
  - `types/AgentCommand.ts` (+8)
  - `types/Agent.ts` (+4/−2)
  - `createWorkflowRuntime/processRunner.ts` (+10/−5): a `streams` object spread into every outcome.
  - New `createWorkflowRuntime/runAgentCall.ts` (136 lines): `createRunAgentCall` plus an `answerOutput` helper (type check on the result, then `logger.warn` and raw output on a throw). It owns `promptsInFlight`.
  - `createWorkflowRuntime/main.ts` (+15/−86, now 234 lines)
  - `createWorkflowRuntime/defaultAgent.ts` (+11/−6): `resolveCommandFn` becomes `resolveCommand`, which returns `{ commandFn, extractAnswer? }`.
- CLI:
  - `types/AgentCommandModule.ts` (+3/−1)
  - `cli-types/src/types.ts` (+2)
  - `jsConfigToRunLumpInput/helpers.ts` (+1)
  - `createCliAgent/helpers.ts` (+2)
  - `createCliAgent/main.ts` (+1)
  - `presets/commands/utils/presentNdjson.js` (+12): `parseNdjsonEvents`, which reuses `classifyLine` and keeps object events only.
  - The 7 preset files: claude-code +26, codex +18, antigravity +23, grok +12, copilot +24, deepseek-harness +14, opencode +12 (each also has a 1-line import change).
- Docs: `workflows.md` (+2), `agents.md` (+9: an `extractAnswer` row in the exports table and an example), `config/types.md` (+6/−1).
- Tests: the 5 test files from testImpl, unskip only.

`npm run build`, `check-types`, `lint`, the core tests (427 passed), the CLI tests (2062 passed), and `test:e2e:ci` (77 passed) all pass.

## Gap (impl)
- Every `expect.yml` file is in the diff, and the diff touches no file outside it.
- `runAgentCall.ts` is 136 lines against the +115 estimate. It holds a separate `answerOutput` helper and the `RecordPromptCall` type.
- `main.ts` lost 86 lines (estimate −82).
- The preset extractors came in under their estimates (12–26 lines against 20–30).
- `docs/config/types.md` also annotates `AgentResult.output`, which the requirements did not list.

## Review

### Problems found
- **An async `extractAnswer` that rejects crashed the host process** (spec gap). The spec says a non-string return falls back and a throw is logged without failing the prompt. But an untyped JS module with `export const extractAnswer = async () => { throw … }` returned a Promise. That was correctly treated as a non-string, but its rejection went unhandled, and the followup host (`internalEntry/main.ts:277`) exits on `unhandledRejection`. Fix: `answerOutput` in `runAgentCall.ts` attaches a `.catch` to a returned Promise that logs the same warning; the raw output is still returned. Test: the fallback case in `createWorkflowRuntime/unit.test.ts` now includes a rejecting async extractor and expects a second warning. Without the fix, Vitest fails it with an unhandled rejection.
- **The `extractAnswer` row in `DOCS/author/agents.md` was cut off from its table** (implementation error). A blank line before the row made it render as stray text with no header. Fix: removed the blank line.
- **Copilot duplicated a text helper** (implementation error). `copilotText` in `copilot.js` repeated `textFrom` from `utils/presentCopilotLine.js`. Fix: `textFrom` is now exported as `copilotText` and reused, which touches one file outside `expect.yml`.
- **`RecordPromptCall` was exported from `runAgentCall.ts` with no importer.** Fix: made it module-local.

### Checked and sound
- Crash, timeout and signal: extraction runs synchronously after `recordCall`. Abort still throws before extraction, timeout counts as failed (raw output, extractor not called), and a kill -9 loses only the in-memory result. History and chunks stay raw (`main.ts` `recordCall` uses `outcome.output`).
- Existing code outside the diff: `mustSucceed` (`recipes/kit/mustSucceed/main.ts:11`) reads `output` only on failure, which is still raw. No CLI or recipe code parses NDJSON from a succeeded `result.output`. The `.lumpcode` helpers are a non-goal (they pin a nightly).
- The skipped path still returns `''` without calling the extractor or recording history, as before the move. `promptsInFlight` moved with `runAgentCall` and its behavior is unchanged.
- Wiring: `defaultAgent` (object modules), `loadCommandModule`, `preparedFrom` and `makeSession` all forward the hook. Both tag-loaded and inline CLI modules are tested.
- Preset extractors match the spec table and the event shapes the presenters already parse. All 7 reset on tool events, keep `result` / `final` primary, return `undefined` on non-NDJSON, do not trim, and share `parseNdjsonEvents`.
- Ambiguity: `parseNdjsonEvents` counts any JSON object line, arrays included, as an event, so plain text with one stray JSON line returns `''` rather than `undefined`. That is acceptable, because the spec only promises `undefined` when stdout has zero JSON events.
- Tests: the per-preset table and the core cases exercise real modules. The "keeps no state between calls" case is weak against pure functions, but the spec asks for it, so it was kept. No constant-mirroring or duplicate tests were found.
- Checks after the review: `npm run lint`, `check-types`, core tests (427 passed) and CLI tests (2062 passed) all pass.
