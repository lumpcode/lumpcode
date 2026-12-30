# Requirements: Schema-constrained `answerFormat` on `prompt()`

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **16** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `agent-prompt-answer` |
| **Packages** | `@lumpcode/core` (`AnswerFormat` types, `AgentResult<T>`, `PromptOptions`/`SessionOptions` split, `AgentCommandInput.answerSchema`, `CommandDescriptor.cleanup`, JSON parsing/validation/repair retries, `formatAnswerSchemaPrompt`), `@lumpcode/cli` (all 7 presets, `createCliAgent`, docs), `@lumpcode/cli-types` / `@lumpcode/cli-utils` (re-exports), `@lumpcode/recipes` (`mustSucceed`). `@lumpcode/dashboard` stays unchanged |

## Problem statement and motivation

Even with clean final assistant text in `AgentResult.output`, workflows and followups that need structured data (such as `{ title, body }` for `openPr`, or a typed triage verdict) still have to hand-roll prompt formatting, markdown-fence stripping, `JSON.parse`, schema validation, and retry loops.

Adding an optional `answerFormat` parameter on `prompt()` lets callers pass a plain JSON Schema or a Standard JSON Schema v1 (such as Zod ≥4.2, Valibot, or ArkType), constrains the harness natively where supported, validates in Lumpcode across all agents, retries schema mismatches in-session, and returns typed `AgentResult<T>` while preserving the raw last answer on failure.

## Goals

- Parameterize `AgentResult<T = string>` as a discriminated union on `succeeded` so `output` narrows to `T` on success and remains `string` (plus optional `error?: string` on format mismatch) on failure, preserving backwards compatibility for plain `AgentResult`.
- Accept plain JSON Schema objects and Standard JSON Schema v1 (`~standard.jsonSchema` + `~standard.validate`) on `prompt()` via `answerFormat: schema | { schema, retries?: number }` (call-only, not on `SessionOptions` or lump `agent`), with zero `zod` dependency in `@lumpcode/core`.
- Enforce the schema natively in the 4 presets with CLI schema flags (`claude-code`, `codex` with `CommandDescriptor.cleanup` for its temp schema file, `antigravity`, `grok`), and append schema instructions in the 3 presets without a CLI flag (`copilot`, `deepseek-harness`, `opencode`), exporting `formatAnswerSchemaPrompt` for custom commands.
- Always parse (with single outer markdown code-fence stripping) and validate in `@lumpcode/core`, running configurable in-session repair retries (default `2`) on exit-`0` mismatch and returning the raw last answer in `output` plus `error` when retries exhaust.
- Widen and narrow `mustSucceed` in `@lumpcode/recipes` (`R extends { succeeded: boolean; output: unknown; error?: string }` returning `R & { succeeded: true }`) so `mustSucceed(res).output` narrows to `T` for `AgentResult<T>`, keeps working for `ShellResult`, and includes `res.error` when throwing.

## Non-goals

- Adding a cross-agent `readonly` option on `prompt()` or `session()` (users control read-only mode via per-agent `options.permissions` when needed).
- Re-exporting `zod` from `lumpcode` or adding `zod` to `@lumpcode/core`.
- Supporting Zod v3 or Zod 4.0–4.1 schemas that lack `~standard.jsonSchema` (rejected up front with a clear message pointing to Standard JSON Schema / Zod ≥4.2 or plain JSON Schema).
- Auto-retrying on non-zero exit codes, timeouts, or aborts.
- Migrating `.lumpcode/helpers/reportWorkflow.ts` or `.lumpcode/templates/prCommentsFollowup.ts` (done after a nightly pins this).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/core` `AgentResult<T = string>` | Discriminated union on `succeeded` + `error?: string` on the `false` branch | Narrows `output` to `T` on success while preserving raw last answer `output` + validation `error` on mismatch without adding a duplicate `answer` field. |
| `@lumpcode/core` types | `JsonSchema`, `StandardJsonSchema<T>`, `AnswerSchema<T>`, `AnswerFormatOptions<S>`, `AnswerFormat<S>`, `InferAnswer<F>`, `InferAnswerSchema<S>` | Supports both plain JSON Schema and zero-dep Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) with type inference on `prompt()`. |
| `@lumpcode/core` `PromptOptions` | `answerFormat?: AnswerFormat<...>` (call-only; excluded from `SessionOptions`) | Configures schema and optional repair `retries` per prompt without dangling options on sessions. |
| `@lumpcode/core` `AgentCommandInput` & `ExtractAnswerInput` | `answerSchema?: JsonObject`; `hasAnswerSchema?: boolean` | Lets adapters enforce the schema natively (or append instructions) and lets `claude-code` read `structured_output`. |
| `@lumpcode/core` `CommandDescriptor` | `cleanup?: () => MaybePromise<void>` | Guarantees leak-free cleanup of per-call temp files (Codex `--output-schema <file>`) in both `runAgentCall` and `runShell` `finally` blocks. |
| `@lumpcode/core` → `@lumpcode/cli-utils` → `lumpcode` | `formatAnswerSchemaPrompt(prompt, answerSchema)` | Lets custom `.lumpcode/commands/*` modules append the standard JSON Schema instruction block in one line. |
| `@lumpcode/recipes` `mustSucceed` | Widens to `R extends { succeeded: boolean; output: unknown; error?: string }`, returns `R & { succeeded: true }`, includes `result.error` | Enables `const { output } = mustSucceed(await session.prompt('...', { answerFormat }))` with typed `output: T` while keeping `ShellResult` unchanged. |

### 1. `AgentResult<T>` and `prompt()` signatures

Callers need typed structured results on success and the raw last answer plus failure reason when validation still fails.

```ts
export type AgentResult<T = string> =
  | { output: T; succeeded: true; exitCode: number | null; timedOut: false }
  | { output: string; error?: string; succeeded: false; exitCode: number | null; timedOut: boolean };

export type JsonSchema = JsonObject;

export interface StandardJsonSchema<T = unknown> {
  readonly '~standard': {
    readonly version: 1;
    readonly validate: (value: unknown) => MaybePromise<
      | { readonly value: T; readonly issues?: undefined }
      | {
          readonly issues: ReadonlyArray<{
            readonly message: string;
            readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
          }>;
        }
    >;
    readonly jsonSchema: {
      readonly input: (options: { readonly target: 'draft-2020-12' }) => Record<string, unknown>;
    };
  };
}

export type AnswerSchema<T = JsonValue> = StandardJsonSchema<T> | JsonSchema;

export type AnswerFormatOptions<S extends AnswerSchema<unknown> = AnswerSchema<JsonValue>> = {
  schema: S;
  /** Repair turns on exit-0 parse/schema mismatch. Default 2; 0 disables retries. */
  retries?: number;
};

export type AnswerFormat<S extends AnswerSchema<unknown> = AnswerSchema<JsonValue>> =
  | S
  | AnswerFormatOptions<S>;
```

- `SessionPromptOptions<Options>` holds the session-shareable fields (`model`, `extraArgs`, `options`, `timeoutMillis`, `label`); `SessionOptions` extends `SessionPromptOptions` (so `answerFormat` is rejected on `agent.session()` at compile time, and at runtime in both `createCliAgent` and core's `createDefaultAgent`).
- `PromptOptions<Options, F>` extends `SessionPromptOptions<Options>` with optional `answerFormat?: F`.
- `CreateAgentInput['runAgentCall']` accepts optional `answerFormat` and returns `Promise<AgentResult<unknown>>`.
- `Agent.prompt` and `AgentSession.prompt` expose typed overloads (keeping `Parameters<Agent['prompt']>` compatible with `options`):
  - `prompt<S extends StandardJsonSchema<unknown>>(text, options & { answerFormat: AnswerFormat<S> }): Promise<AgentResult<InferAnswerSchema<S>>>`
  - `prompt<T = JsonValue>(text, options & { answerFormat: AnswerFormat<JsonSchema> }): Promise<AgentResult<T>>`
  - `prompt(text, options?: SessionPromptOptions<Options> & { answerFormat?: undefined }): Promise<AgentResult>`
  - `prompt(text, options?: PromptOptions<Options>): Promise<AgentResult<unknown>>`

### 2. Schema resolution, parsing, validation, and repair retries

All schema handling is owned by core helpers (`packages/core/src/helpers/createWorkflowRuntime/answerFormat.ts` and `validateJsonSchema.ts`); presets stay zero-dep and never validate JSON.

- **Up-front normalization** (before spawning any process):
  - Reject non-plain-object `answerFormat` values (`null`, primitives, arrays) with a clear thrown Error before spawning.
  - Unwrap `{ schema, retries }` when `'schema' in format && format.schema !== undefined`; otherwise treat `format` as the bare schema with `retries = 2`.
  - Reject negative, NaN, or non-integer `retries` with a clear thrown Error before spawning.
  - If `'~standard' in schema`: require `version === 1`, `typeof validate === 'function'`, and `typeof jsonSchema?.input === 'function'`. If `jsonSchema.input` is missing (such as Zod v3 or 4.0–4.1), throw a clear Error stating that `answerFormat` requires a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) or a plain JSON Schema object. Call `jsonSchema.input({ target: 'draft-2020-12' })` once to produce `answerSchema: JsonObject`.
  - Otherwise require a non-null plain object as `answerSchema`.
- **Parsing**:
  - Trim the extracted answer string and try `JSON.parse`.
  - If that fails and the trimmed string is wrapped in a single outer markdown code fence (```` ```json ... ``` ```` or ```` ``` ... ``` ````), strip the fence and try `JSON.parse` once more.
  - Do not extract JSON substrings from surrounding prose.
- **Validation**:
  - For Standard JSON Schema: `await schema['~standard'].validate(parsed)` (formats `issues` with optional `path` segments, e.g. `foo.bar: message`, on failure; uses `result.value` on success so transforms/defaults apply).
  - For plain JSON Schema (`validateJsonSchema.ts`): validate `parsed` against `answerSchema` supporting the standard draft-07 / draft-2020-12 keywords (`type` string or string array including `integer`, `properties`, `required`, boolean or schema-valued `additionalProperties`, `items`, `prefixItems`, `enum`, `const`, `anyOf`, `oneOf`, `allOf`, `not`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, deep-equal `uniqueItems`, `$defs`/`definitions` + local `#/...` `$ref` with cycle guard).
- **Repair retry loop** (in `runAgentCall.ts`):
  - `promptsInFlight` holds `callInput.sessionId` for the entire outer retry loop so no concurrent prompt interleaves between Turn 1 and repair turns; each attempt runs its own `stream.beginCall()` / `emit({ kind: 'start', ... })` / `descriptor.cleanup()` / `stream.finishCall()` / `emitEnd()` / `recordCall()` cycle.
  - Agent runs Turn 1 and exits non-zero, times out, or aborts → **no retry**; return immediately.
  - Command returns `descriptor == null` (skipped, e.g. blank prompt) when `answerFormat` is set → **no retry**; return `{ output: '', error: 'Prompt was skipped (no command executed); cannot satisfy answerFormat.', succeeded: false, exitCode: 0, timedOut: false }` so `succeeded: true` always guarantees `output: T`.
  - Agent exits `0`, then JSON parse or schema validation fails:
    - If `attempt < retries`, `signal` is not aborted, and remaining `timeoutMillis` (when set) is `> 0`: run a repair turn in the **same session** with `answerSchema` still passed, `timeoutMillis` set to the remaining budget (when set), label `${label} (format retry ${attempt + 1}/${retries})`, and prompt instructing *"Your previous answer did not match the required JSON Schema: `<error>`. Do not edit files or run tools. Reply with ONLY a valid JSON value matching this schema:"* followed by the compact JSON Schema.
    - Each repair turn is logged to the transcript and `onHistoryEntry` like any normal prompt.
    - If a repair turn exits non-zero or times out, stop immediately and return `{ output: outcome.output, succeeded: false, exitCode: outcome.exitCode, timedOut: outcome.timedOut }`.
    - When retries exhaust on exit-`0` mismatch (or remaining `timeoutMillis <= 0` prevents another retry), return `{ output: lastRawAnswer, error: lastValidationError, succeeded: false, exitCode: 0, timedOut: false }`, keeping the raw unprefixed last answer in `output` so callers can still read or fall back to it.

### 3. `CommandDescriptor.cleanup` lifecycle

Codex requires `--output-schema <FILE>` on disk; per-call cleanup prevents temp-file leaks without requiring presets to hook into workflow teardown.

- `CommandDescriptor` adds `cleanup?: () => MaybePromise<void>`.
- Both `runAgentCall` (after each attempt's `runRuntimeBinary` settles, before returning and before any repair retry turn starts) and `runShell` (when passed a `CommandDescriptor`) run `await descriptor?.cleanup?.()` inside their `finally` block (normal exit, non-zero exit, timeout, abort, or spawn error).
- Errors thrown by `cleanup` are logged via `logger?.warn(...)` and never mask the process outcome or abort.

### 4. Preset wiring (all 7 presets)

No `supportsAnswerSchema` capability flag is added; each adapter owns how `answerSchema` reaches its harness.

| Preset | When `answerSchema` is set |
| --- | --- |
| `claude-code` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. Updates `extractAnswer` so when `hasAnswerSchema` is `true` and the `result` event has `structured_output !== undefined`, it returns `JSON.stringify(event.structured_output)` before falling back to `event.result`. |
| `codex` | Writes `JSON.stringify(answerSchema)` to a unique file in `os.tmpdir()`, passes `--output-schema`, `schemaPath` before `resume`, and returns `cleanup` removing that file (`rm(schemaPath, { force: true })`). |
| `antigravity` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. |
| `grok` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. |
| `copilot` | Appends schema instructions to `trimmedPrompt` via shared `./utils/appendAnswerSchemaPrompt.js`. |
| `deepseek-harness` | Appends schema instructions to `trimmedPrompt` via `./utils/appendAnswerSchemaPrompt.js`. |
| `opencode` | Appends schema instructions to `trimmedPrompt` via `./utils/appendAnswerSchemaPrompt.js`. |

- `@lumpcode/core` exports `formatAnswerSchemaPrompt(prompt: string, answerSchema: JsonSchema): string` (re-exported by `@lumpcode/cli-utils` and `lumpcode`) for custom command authors.

## Technical approach

1. `@lumpcode/core` types & helper: add `packages/core/src/types/AnswerFormat.ts`, update `Agent.ts` (`AgentResult<T>`, `SessionPromptOptions`, `PromptOptions`, overloads on `Agent`/`AgentSession`, `CreateAgentInput.runAgentCall`) and `AgentCommand.ts` (`answerSchema`, `cleanup`, `ExtractAnswerInput.hasAnswerSchema`), export `formatAnswerSchemaPrompt` from `packages/core/src/utils/formatAnswerSchemaPrompt/`.
2. `@lumpcode/core` runtime: add `packages/core/src/helpers/createWorkflowRuntime/answerFormat.ts` (normalization, JSON + fence parsing, Standard Schema validation, repair prompt builder) and `validateJsonSchema.ts` (plain JSON Schema validator), wire `cleanup` and repair retries in `createWorkflowRuntime/runAgentCall.ts`, run `descriptor.cleanup` in `runShell` (`createWorkflowRuntime/main.ts`), and forward `answerFormat` + reject `answerFormat` on `session()` in `defaultAgent.ts`.
3. `@lumpcode/cli` & authoring re-exports: forward `answerFormat` in `createCliAgent/main.ts`, reject `answerFormat` in `createCliAgent/helpers.ts` `validateSessionOptions` (moving a small helper out of `createCliAgent/main.ts` if needed to stay under 300 effective lines); re-export new types from `@lumpcode/cli-types` and `formatAnswerSchemaPrompt` from `@lumpcode/cli-utils`.
4. Presets: add `packages/apps/cli/src/presets/commands/utils/appendAnswerSchemaPrompt.js` and update all 7 preset files (plus `claude-code.js` `structured_output` extraction and `codex.js` temp file + `cleanup`).
5. `@lumpcode/recipes`: update `packages/recipes/src/kit/mustSucceed/main.ts` to constrain `R extends { succeeded: boolean; output: unknown; error?: string }`, return `R & { succeeded: true }`, and include `result.error` when present.
6. Docs: update `DOCS/author/workflows.md`, `DOCS/author/agents.md`, `DOCS/config/types.md`, and `DOCS/examples/building-blocks.md`.
7. Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/core`)**:
  - `packages/core/src/helpers/createWorkflowRuntime/answerFormat.unit.test.ts`: plain JSON Schema validation (all supported keywords, `type` arrays, `integer`, schema-valued `additionalProperties`, deep-equal `uniqueItems`, `$defs`/`$ref` + cycle guard), Standard JSON Schema v1 sync/async validation + transform output + `issues[].path` formatting, rejection of non-plain-object `answerFormat` and Zod-like objects lacking `~standard.jsonSchema`, invalid `retries` rejection, markdown code-fence stripping (and non-extraction from prose), repair retry loop (recovers on retry 1/2, stops on `retries: 0`, preserves raw last answer in `output` + `error` on exhaustion or remaining `timeoutMillis <= 0`, no retry on non-zero exit/timeout/abort, skipped `descriptor == null` returns `succeeded: false` with `error` and no retry, per-attempt start/end/history events under outer `promptsInFlight`), `defaultAgent` rejecting `answerFormat` on `session()`, and `CommandDescriptor.cleanup` firing in both `runAgentCall` and `runShell` on exit, non-zero exit, timeout, abort, and swallowing cleanup errors with a warning.
  - `packages/core/src/types/typedVariables.types.test.ts`: type checks `AgentResult<T>`, `StandardJsonSchema` inference (with `Record<string, unknown>` `jsonSchema.input` return), plain `JsonSchema` + explicit `prompt<T>()`, passing a typed `PromptOptions` variable, and `@ts-expect-error` rejecting `answerFormat` on `agent.session()`.
- **Unit (`@lumpcode/cli`)**:
  - `packages/apps/cli/src/presets/commands/answerSchema.unit.test.ts`: verifies native flags on `claude-code` (`--json-schema`), `codex` (`--output-schema <tmpfile>` before `resume` + `cleanup` deletes the file), `antigravity` (`--json-schema`), `grok` (`--json-schema`), prompt suffix on `copilot` / `deepseek-harness` / `opencode`, and `claude-code` `extractAnswer` preferring `structured_output` when `hasAnswerSchema: true`.
  - `packages/apps/cli/src/utils/createCliAgent/unit.test.ts`: verifies `answerFormat` forwards to `runAgentCall` on `prompt()` and is rejected on `agent.session()`.
- **Unit (`@lumpcode/recipes`)**:
  - `packages/recipes/src/kit/mustSucceed/unit.test.ts`: verifies narrowed return type (`output: T`) for `AgentResult<T>`, preserved `ShellResult` return type (`succeeded: true`, `output: string`, never `never`), and thrown message includes `result.error` alongside `result.output`.
- **Full validation**:
  - `npm run build`, `npm run check-types`, `npm run lint`, unit tests (`@lumpcode/core`, `@lumpcode/cli`, `@lumpcode/recipes`), and `npm run test:e2e:ci -w=@lumpcode/cli`.

## Docs updates

- `packages/apps/cli/DOCS/author/workflows.md`: document `answerFormat` (JSON Schema and Standard JSON Schema / Zod ≥4.2, `{ schema, retries }`, failure `output` + `error`, and `mustSucceed` narrowing).
- `packages/apps/cli/DOCS/author/agents.md`: document `answerSchema`, `cleanup`, `hasAnswerSchema`, and `formatAnswerSchemaPrompt` for custom command modules, plus native vs prompt-fallback table for the 7 presets.
- `packages/apps/cli/DOCS/config/types.md`: update `AgentResult<T>`, `PromptOptions`, `SessionOptions`, `AgentCommandInput`, `CommandDescriptor`, and add `AnswerFormat` / `StandardJsonSchema` types.
- `packages/apps/cli/DOCS/examples/building-blocks.md`: update the triage example to show structured `answerFormat` (or clean `output`).

## Acceptance criteria

- `prompt(text, { answerFormat })` with a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) infers `T` on `res.output` when `res.succeeded === true`, with zero `zod` dependency in `@lumpcode/core`.
- `prompt<T>(text, { answerFormat: jsonSchema })` validates against the JSON Schema and narrows `res.output` to `T` when `res.succeeded === true`.
- `answerFormat` on `agent.session()` is rejected at compile time and at runtime (both `createCliAgent` and core `createDefaultAgent`).
- On exit-`0` parse or schema mismatch, `prompt()` runs up to `retries` (default `2`) in-session repair turns and, if still invalid (or remaining `timeoutMillis <= 0`), returns `{ succeeded: false, output: <raw last answer>, error: <validation reason>, exitCode: 0, timedOut: false }`; skipped commands (`descriptor == null`) return `{ succeeded: false, output: '', error: ..., exitCode: 0, timedOut: false }` without retry; non-zero exit, timeout, and abort never trigger repair retries.
- `claude-code`, `codex` (with `cleanup` deleting its `os.tmpdir()` schema file in `finally`, and `runShell` also honoring `CommandDescriptor.cleanup`), `antigravity`, and `grok` pass their native CLI schema flag; `copilot`, `deepseek-harness`, and `opencode` append schema instructions via `appendAnswerSchemaPrompt.js`; `claude-code` `extractAnswer` reads `structured_output` when `hasAnswerSchema` is `true`.
- `mustSucceed` constrains `R extends { succeeded: boolean; output: unknown; error?: string }`, narrows its return to `R & { succeeded: true }` (so `AgentResult<T>` gives `output: T` and `ShellResult` stays `ShellResult & { succeeded: true }`), and includes `result.error` when throwing.
- `npm run build`, `npm run check-types`, `npm run lint`, unit tests across touched packages, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
