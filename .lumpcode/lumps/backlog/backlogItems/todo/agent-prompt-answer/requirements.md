# Requirements: Clean final agent answer in `AgentResult.output`

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **14** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (`ProcessOutcome` stdout/stderr split, `ExtractAnswerFn`, `AgentCommandSource`, `runAgentCall`), `@lumpcode/cli` (`AgentCommandModule`, `createCliAgent`, `jsConfigToRunLumpInput`, all 7 shipped presets, docs), `@lumpcode/cli-types` (type re-exports). `@lumpcode/recipes` and `@lumpcode/dashboard` stay unchanged |

## Problem statement and motivation

`agent.prompt()` and `session.prompt()` currently return raw concatenated `stdout + stderr` in `AgentResult.output`. Because every shipped preset runs in streaming NDJSON mode (`stream-json` / `--json` / `--format json`), workflows and followups cannot read what the agent actually answered without inventing scratch files in `.lumpcode/.cache/` (for example `prCommentsFollowup` and `reportWorkflow`) or parsing preset-specific NDJSON.

Returning the agent's clean final assistant message in `AgentResult.output` on succeeded prompts fixes the existing contract with zero new fields on `AgentResult`, while keeping raw output intact in transcripts, `keepHistory`, and failure diagnostics.

## Goals

- Keep `stdout` and `stderr` separate inside `ProcessOutcome` so answer extraction reads `stdout` without stderr corruption, while raw `output = stdout + stderr` stays unchanged for transcripts, `keepHistory`, and failures.
- Add optional `extractAnswer` on `AgentCommandSource` (`@lumpcode/core`) and `AgentCommandModule` (`@lumpcode/cli`), wired through `loadCommandModule`, `createCliAgent`, and `createDefaultAgent`.
- Populate `AgentResult.output` with the extracted final assistant answer on succeeded prompts, falling back safely to raw `output` when `extractAnswer` is omitted, returns `undefined`, or throws.
- Implement `extractAnswer` on all 7 shipped presets (`claude-code`, `codex`, `antigravity`, `grok`, `copilot`, `deepseek-harness`, `opencode`) from their existing NDJSON event streams.

## Non-goals

- Schema-constrained structured output (`answerFormat`), `CommandDescriptor.cleanup`, and repair retries (handled in follow-up item `agent-answer-format`).
- Adding a separate `answer` field alongside `output` on `AgentResult` (unifying on `output` keeps the surface minimal).
- Changing `keepHistory` entries, live transcript rendering (`presentOutput`), or `ShellResult.output`.
- Migrating `.lumpcode/helpers/reportWorkflow.ts` or `.lumpcode/templates/prCommentsFollowup.ts` (they import from the pinned nightly in `.lumpcode/package.json` and update after a nightly ships this).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/core` types | `ExtractAnswerInput`, `ExtractAnswerFn` | Typed contract for command adapters to extract the final assistant text from raw process streams. |
| `@lumpcode/core` `AgentCommandSource` & `CreateAgentInput['runAgentCall']` | `extractAnswer?: ExtractAnswerFn` | Lets both core inline modules and CLI command modules supply an answer extractor without adding a second field on `AgentResult`. |
| `@lumpcode/cli` `AgentCommandModule` & `@lumpcode/cli-types` | `extractAnswer?: ExtractAnswerFn` (and re-export `ExtractAnswerFn`, `ExtractAnswerInput`) | Exposes the optional named export on preset and `.lumpcode/commands/*` modules. |

### 1. Core extraction contract and fallback rules

Workflows should read the agent's final answer directly from `result.output` without losing raw diagnostics on failure or breaking custom commands that print plain text.

```ts
export type ExtractAnswerInput = {
  stdout: string;
  stderr: string;
};

/** Extracts the final assistant answer text from a succeeded prompt's output; undefined falls back to raw output. */
export type ExtractAnswerFn = (input: ExtractAnswerInput) => string | undefined;

export type AgentCommandSource<Options extends JsonObject = JsonObject> =
  | AgentCommandFn<Options>
  | { command: AgentCommandFn<Options>; extractAnswer?: ExtractAnswerFn };
```

- `ProcessOutcome` keeps `stdout: string` and `stderr: string` alongside `output: string` (`output = stdout + stderr`).
- `recordCall` (`keepHistory`) and live `CommandOutputEvent` streaming keep using raw `outcome.output` and raw chunks unchanged.
- `runAgentCall` computes `AgentResult.output` as follows:
  - Skipped command (`descriptor == null`): returns `{ output: '', succeeded: true, exitCode: 0, timedOut: false }` as today.
  - Failed process (`outcome.succeeded === false`, including non-zero exit and timeout): does **not** call `extractAnswer`; returns raw `outcome.output`.
  - Succeeded process (`outcome.succeeded === true`) with no `extractAnswer`: returns raw `outcome.output` (existing custom commands and bare `AgentCommandFn`s stay unchanged).
  - Succeeded process with `extractAnswer`: calls `extractAnswer({ stdout: outcome.stdout, stderr: outcome.stderr })` inside `try / catch`:
    - Returned `string` (including `''` on a pure tool-only turn with no closing text): used as `AgentResult.output`.
    - Returned `undefined` or a non-string value (for example stdout was not recognized NDJSON, or an untyped JS module returned another type): falls back to `outcome.output`.
    - Thrown error: logs a warning via `logger?.warn(...)` and falls back to `outcome.output` without failing the prompt.

Trace on a multi-tool turn:
- Agent runs 3 tool calls with narration, then emits a final assistant answer and exits `0`.
- `runAgentCall` records raw `outcome.output` to history, then calls `extractAnswer({ stdout, stderr })`.
- `extractAnswer` returns only the final assistant answer (no NDJSON framing, no stderr, no earlier tool-call narration).
- So `result.output` holds that clean answer while `keepHistory` and the transcript keep the full session trace.

### 2. Shipped preset extractors (all 7 presets)

Every shipped preset runs in NDJSON mode and exports `extractAnswer` (plain ESM, Node builtins + `./utils/` only). One shared `parseNdjsonEvents` helper exported from the existing `packages/apps/cli/src/presets/commands/utils/presentNdjson.js` parses JSON lines from `stdout` (ignoring blank lines and non-JSON noise) and returns `undefined` when zero valid JSON events were seen so unexpected plain-text output falls back to raw `output`.

| Preset | Final answer extracted from NDJSON `stdout` |
| --- | --- |
| `claude-code` | `result` string on the last `type === 'result'` event; if absent, joined text (`typeof message.content === 'string'` or `type === 'text'` blocks) of the last `type === 'assistant'` message after any `tool_use` block (resetting on `tool_use`); `''` if valid NDJSON had neither. |
| `codex` | `item.text` of the last `type === 'item.completed'` event whose `item.type === 'agent_message'` after the last tool item (`command_execution`, `file_change`, `mcp_tool_call`; resetting on tool items); `''` if valid NDJSON had none. |
| `antigravity` | `result.response` on the last `event === 'result'` event; if absent, concatenated `text_delta` chunks of the last `step_update` `agent_response` step (grouped by `step_index`, resetting on any `tool` or subagent step); `''` if valid NDJSON had neither. |
| `grok` | Concatenated `data` of `type === 'text'` events after the last `type === 'tool_call'` event (resetting the buffer on every `tool_call`); `''` if valid NDJSON had none after the last tool call. |
| `copilot` | Text (`content`, `delta`, or `text`) of the last `type === 'assistant.message'` event after the last `tool.execution_start`, or concatenated `assistant.message_delta` chunks after the last `tool.execution_start` when no `assistant.message` followed (resetting both on every `tool.execution_start`); `''` if valid NDJSON had neither. |
| `deepseek-harness` | `text` on the last `type === 'final'` event; if absent, `text` on the last `type === 'text'` event after the last `tool_call` (resetting on every `tool_call`); `''` if valid NDJSON had neither. |
| `opencode` | Concatenated `part.text` of `type === 'text'` events after the last `type === 'tool_use'` event (resetting on every `tool_use`); `''` if valid NDJSON had none after the last tool use. |

- All 7 presets reset their captured text on tool events (while keeping authoritative `result` / `final` events primary where present), so a turn that narrates before a tool and exits `0` with no closing text returns `''` rather than pre-tool narration.
- Extractors return the event's text as emitted by the harness (do not strip internal formatting or auto-trim; callers decide whether to `.trim()`).
- Extractors must not mutate module-level state so parallel lump lines never interfere.

### 3. CLI module loading and wiring

- `loadCommandModule` (`packages/apps/cli/src/utils/jsConfigToRunLumpInput/helpers.ts`) forwards `extractAnswer` onto the cached `AgentCommandModule` alongside `presentOutput`, `createSession`, `sessionExists`, and `deleteSession`.
- `createCliAgent` (`helpers.ts` `preparedFrom` + `main.ts` `makeSession`) forwards `prepared.extractAnswer` to `runAgentCall` (covering both tag-loaded commands and inline command modules in workflows and followups).
- `createDefaultAgent` (`packages/core/src/helpers/createWorkflowRuntime/defaultAgent.ts`) forwards `extractAnswer` when given an `AgentCommandSource` object module.

## Technical approach

1. `@lumpcode/core` types (`AgentCommand.ts`, `Agent.ts`): add `ExtractAnswerInput` and `ExtractAnswerFn`, extend `AgentCommandSource` and `CreateAgentInput['runAgentCall']`.
2. `@lumpcode/core` runtime (`processRunner.ts`, `runAgentCall.ts`, `main.ts`, `defaultAgent.ts`): preserve `stdout`/`stderr` on `ProcessOutcome`, extract `runAgentCall` from `createWorkflowRuntime/main.ts` (currently near the 300-line lint cap) into `createWorkflowRuntime/runAgentCall.ts`, invoke `extractAnswer` defensively on succeeded non-skipped calls, and forward `extractAnswer` from object modules in `defaultAgent`.
3. `@lumpcode/cli` & `@lumpcode/cli-types`: add `extractAnswer` to `AgentCommandModule`, re-export `ExtractAnswerFn` / `ExtractAnswerInput` from `@lumpcode/cli-types`, forward `extractAnswer` in `jsConfigToRunLumpInput/helpers.ts` and `createCliAgent/{helpers,main}.ts`.
4. Shipped presets: add `parseNdjsonEvents` to `packages/apps/cli/src/presets/commands/utils/presentNdjson.js` and export `extractAnswer` from all 7 preset files (`claude-code.js`, `codex.js`, `antigravity.js`, `grok.js`, `copilot.js`, `deepseek-harness.js`, `opencode.js`).
5. Docs: update `packages/apps/cli/DOCS/author/workflows.md`, `packages/apps/cli/DOCS/author/agents.md`, and `packages/apps/cli/DOCS/config/types.md`.
6. Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/core`)**:
  - `packages/core/src/helpers/createWorkflowRuntime/unit.test.ts`: `extractAnswer` receives unmixed `stdout`/`stderr` and sets `result.output` on success while `onHistoryEntry` keeps raw `stdout + stderr`; `''` return is preserved; `undefined` and non-string returns fall back to raw output; thrown `extractAnswer` logs a warning and falls back to raw output; failed (non-zero / timeout) and skipped (`null`) calls do not call `extractAnswer` and keep raw failure output / `''`; `defaultAgent` forwards `extractAnswer` from object modules.
- **Unit (`@lumpcode/cli`)**:
  - `packages/apps/cli/src/presets/commands/extractAnswer.unit.test.ts`: covers all 7 presets on multi-tool transcripts (extracts final answer only, drops narration/thinking/tool events/stderr), tool-ending turns with pre-tool narration (`''`, not pre-tool narration), pure tool-only transcripts (`''`), `claude-code` string `message.content` fallback, non-JSON plain output (`undefined` fallback), and parallel-call statelessness.
  - `packages/apps/cli/src/utils/createCliAgent/unit.test.ts`: verifies `extractAnswer` is forwarded from both tag-loaded and inline `AgentCommandModule`s to `runAgentCall`.
  - `packages/apps/cli/src/utils/jsConfigToRunLumpInput/testing/general.unit.test.ts`: verifies `loadWorkflowCommandModule` preserves exported `extractAnswer`.
  - `packages/apps/cli/src/types/AgentCommandModule.types.test.ts`: type-checks `extractAnswer` on `AgentCommandModule`.
- **Integration / E2E**:
  - `npm run build`, `npm run check-types`, `npm run lint`, package unit tests (`@lumpcode/core`, `@lumpcode/cli`), and `npm run test:e2e:ci -w=@lumpcode/cli`.

## Docs updates

- `packages/apps/cli/DOCS/author/workflows.md`: document that `prompt()`'s `result.output` holds the agent's final answer on shipped presets (raw output on failure and in history/transcripts).
- `packages/apps/cli/DOCS/author/agents.md`: document optional `extractAnswer` export on custom command modules.
- `packages/apps/cli/DOCS/config/types.md`: add `ExtractAnswerInput`, `ExtractAnswerFn`, and `extractAnswer?` on `AgentCommandModule`.

## Acceptance criteria

- On a succeeded prompt with any of the 7 shipped presets, `result.output` equals the final assistant message extracted from NDJSON `stdout` (no JSON event framing, no stderr, no pre-tool narration), and a turn ending on a tool call with no closing text returns `''`.
- On a failed or timed-out prompt, `result.output` still contains raw `stdout + stderr` and `extractAnswer` is not called.
- `keepHistory` entries and live transcripts still receive the raw process output unchanged.
- A custom command without `extractAnswer`, or an `extractAnswer` returning `undefined`, a non-string, or throwing (logged as warning), falls back to raw output without failing the prompt; returning `''` yields `''`.
- All 7 presets share one NDJSON line-parsing helper (`parseNdjsonEvents` in `presentNdjson.js`) with no duplicate NDJSON split/parse loops across preset files.
- `npm run build`, `npm run check-types`, `npm run lint`, unit tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
