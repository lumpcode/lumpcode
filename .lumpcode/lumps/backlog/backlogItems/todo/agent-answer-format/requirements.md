# Requirements: Schema-constrained `answerFormat` on `prompt()`

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **16** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `agent-prompt-answer` |
| **Packages** | `@lumpcode/core` (`StandardJsonSchema`, `AnswerFormat`, `JsonSchemaValidatorFn`, `AgentResult<T>`, call-only `PromptOptions.answerFormat`, `AgentCommandInput.answerSchema`, `CommandDescriptor.cleanup`, JSON parsing/validation/repair retries, `validateJsonSchema` DI on `RunLumpInput` / `CreateWorkflowRuntimeInput`), `@lumpcode/cli` (`zod@^4.3.0`, `validateJsonSchema` injector wired in workflows & followups, all 7 presets, `createCliAgent`, docs), `@lumpcode/cli-types` (type re-exports), `@lumpcode/recipes` (`mustSucceed`). `@lumpcode/cli-utils` and `@lumpcode/dashboard` stay unchanged |

## Problem statement and motivation

Even with clean final assistant text in `AgentResult.output`, workflows and followups that need structured data (such as `{ title, body }` for `openPr`, or a typed triage verdict) still have to hand-roll prompt formatting, markdown-fence stripping, `JSON.parse`, schema validation, and retry loops.

Adding an optional `answerFormat` parameter on `prompt()` lets callers pass a plain JSON Schema or a Standard JSON Schema v1 (such as Zod ≥4.2, Valibot, or ArkType), constrains the harness natively where supported, validates in Lumpcode across all agents, retries schema mismatches in-session, and returns typed `AgentResult<T>` while preserving the raw last answer on failure.

## Goals

- Parameterize `AgentResult<T = string>` as a discriminated union on `succeeded` so `output` narrows to `T` on success and remains `string` (plus optional `error?: string` on format mismatch) on failure, preserving backwards compatibility for plain `AgentResult`.
- Accept plain JSON Schema (`JsonObject`) and Standard JSON Schema v1 (`~standard.jsonSchema` + `~standard.validate`) on `prompt()` via `answerFormat: schema | { schema, retries?: number }` (call-only, not on `SessionOptions` or lump `agent`), with zero `zod` or new runtime dependency in `@lumpcode/core`.
- Keep plain JSON Schema validation out of `@lumpcode/core` via an optional `validateJsonSchema` injector on `RunLumpInput` / `CreateWorkflowRuntimeInput`, injected by `@lumpcode/cli` (using Zod's `z.fromJSONSchema`) for both workflows and followups.
- Enforce the schema natively in the 4 presets with CLI schema flags (`claude-code`, `codex` with `CommandDescriptor.cleanup` for its temp schema file, `antigravity`, `grok`), and append schema instructions in the 3 presets without a CLI flag (`copilot`, `deepseek-harness`, `opencode`).
- Always parse (with single outer markdown code-fence stripping) and validate in `@lumpcode/core`, running configurable in-session repair retries (default `2`) on exit-`0` mismatch and returning the raw last answer in `output` plus `error` when retries exhaust.
- Widen and narrow `mustSucceed` in `@lumpcode/recipes` (`R extends { succeeded: boolean; output: unknown; error?: string }` returning `R & { succeeded: true }`) so `mustSucceed(res).output` narrows to `T` for `AgentResult<T>`, keeps working for `ShellResult`, and includes `res.error` when throwing.

## Non-goals

- Adding a cross-agent `readonly` option on `prompt()` or `session()` (users control read-only mode via per-agent `options.permissions` when needed).
- Re-exporting `zod` from `lumpcode`, adding `zod` to `@lumpcode/core`, or maintaining a hand-rolled JSON Schema validator in `@lumpcode/core`.
- Supporting Zod v3 or Zod 4.0–4.1 schemas that lack `~standard.jsonSchema` (rejected up front with a clear message pointing to Standard JSON Schema / Zod ≥4.2 or plain JSON Schema).
- Auto-retrying on non-zero exit codes, timeouts, or aborts.
- Migrating `.lumpcode/helpers/reportWorkflow.ts` or `.lumpcode/templates/prCommentsFollowup.ts` (done after a nightly pins this).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/core` `AgentResult<T = string>` | Discriminated union on `succeeded` + `error?: string` on the `false` branch | Narrows `output` to `T` on success while preserving raw last answer `output` + validation `error` on mismatch without adding a duplicate `answer` field. |
| `@lumpcode/core` & `@lumpcode/cli-types` | `StandardJsonSchema<T = unknown>`, `AnswerFormat<S = StandardJsonSchema \| JsonObject>` | Supports both plain JSON Schema (`JsonObject`) and zero-dep Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) with type inference on `prompt()`. |
| `@lumpcode/core` `PromptOptions` | `answerFormat?: AnswerFormat` (call-only; excluded from `SessionOptions`) | Configures schema and optional repair `retries` per prompt without dangling options on sessions. |
| `@lumpcode/core` `RunLumpInput` & `CreateWorkflowRuntimeInput` | `validateJsonSchema?: JsonSchemaValidatorFn` | Dependency-injected plain JSON Schema validator so `@lumpcode/core` stays free of `zod` and hand-rolled schema validation; `@lumpcode/cli` wires it automatically. |
| `@lumpcode/core` `AgentCommandInput` | `answerSchema?: JsonObject` | Lets adapters enforce the schema natively (or append instructions). |
| `@lumpcode/core` `CommandDescriptor` | `cleanup?: () => MaybePromise<void>` | Guarantees leak-free cleanup of per-call temp files (Codex `--output-schema <file>`) in both `runAgentCall` and `runShell` `finally` blocks. |
| `@lumpcode/recipes` `mustSucceed` | Constrains `R extends { succeeded: boolean; output: unknown; error?: string }`, returns `R & { succeeded: true }`, includes `result.error` | Enables `const { output } = mustSucceed(await session.prompt('...', { answerFormat }))` with typed `output: T` while keeping `ShellResult` unchanged. |

### 1. `AgentResult<T>` and `prompt()` signatures

Callers need typed structured results on success and the raw last answer plus failure reason when validation still fails.

```ts
export type AgentResult<T = string> =
  | { output: T; succeeded: true; exitCode: number | null; timedOut: false }
  | { output: string; error?: string; succeeded: false; exitCode: number | null; timedOut: boolean };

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

export type AnswerFormat<S = StandardJsonSchema | JsonObject> =
  | S
  | { schema: S; /** Repair turns on exit-0 parse/schema mismatch. Default 2; 0 disables retries. */ retries?: number };

export type JsonSchemaValidatorFn = (
  schema: JsonObject,
  value: unknown,
) => MaybePromise<Success<unknown> | Failure<string>>;
```

- `PromptOptions<Options extends JsonObject = JsonObject>` adds `answerFormat?: AnswerFormat`. Inside `packages/core/src/types/Agent.ts`, an unexported `type BasePromptOptions<Options extends JsonObject = JsonObject> = Omit<PromptOptions<Options>, 'answerFormat'>` is extended by `NamedSessionOptions` and `AnonymousSessionOptions`, so `answerFormat` is rejected on `agent.session()` at compile time (and at runtime in `createCliAgent`'s `validateSessionOptions`, matching all other `SessionOptions` runtime checks).
- `CreateAgentInput['runAgentCall']` accepts optional `answerFormat` and returns `Promise<AgentResult<unknown>>`.
- `Agent.prompt` and `AgentSession.prompt` expose 3 typed overloads (keeping `Parameters<Agent['prompt']>` compatible with `options`):
  - `prompt<T = JsonValue>(text: string, options: BasePromptOptions<Options> & { answerFormat: AnswerFormat<StandardJsonSchema<T> | JsonObject> }): Promise<AgentResult<T>>`
  - `prompt(text: string, options?: BasePromptOptions<Options> & { answerFormat?: undefined }): Promise<AgentResult>`
  - `prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult<unknown>>`

### 2. Schema resolution, parsing, validation, and repair retries

Core owns schema normalization, parsing, Standard Schema validation, and the repair loop (`packages/core/src/helpers/createWorkflowRuntime/answerFormat.ts` + `runAgentCall.ts`); CLI injects plain JSON Schema validation via Zod (`packages/apps/cli/src/utils/validateJsonSchema/main.ts`); presets stay zero-dep and never validate JSON.

- **Up-front normalization** (before spawning any process):
  - Reject non-plain-object `answerFormat` values (`null`, primitives, arrays) with a clear thrown Error before spawning.
  - Unwrap `{ schema, retries }` when `'schema' in format && format.schema !== undefined`; otherwise treat `format` as the bare schema with `retries = 2`.
  - Reject negative, NaN, or non-integer `retries` with a clear thrown Error before spawning.
  - If `'~standard' in schema`: require `version === 1`, `typeof validate === 'function'`, and `typeof jsonSchema?.input === 'function'`. If `jsonSchema.input` is missing (such as Zod v3 or 4.0–4.1), throw a clear Error stating that `answerFormat` requires a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) or a plain JSON Schema object. Call `jsonSchema.input({ target: 'draft-2020-12' })` once to produce `answerSchema: JsonObject`.
  - Otherwise require a non-null plain object as `answerSchema` and require `validateJsonSchema` to be injected (if a direct `@lumpcode/core` caller omits `validateJsonSchema`, throw a clear Error before spawning stating that plain JSON Schema `answerFormat` requires `validateJsonSchema` or a Standard JSON Schema).
- **Parsing**:
  - Trim the extracted answer string and try `JSON.parse`.
  - If that fails and the trimmed string is wrapped in a single outer markdown code fence (```` ```json ... ``` ```` or ```` ``` ... ``` ````), strip the fence and try `JSON.parse` once more.
  - Do not extract JSON substrings from surrounding prose.
- **Validation**:
  - For Standard JSON Schema: `await schema['~standard'].validate(parsed)` (formats `issues` with optional `path` segments, e.g. `foo.bar: message`, on failure; uses `result.value` on success so transforms/defaults apply).
  - For plain JSON Schema: `await validateJsonSchema(answerSchema, parsed)`. In `@lumpcode/cli`, the injected `validateJsonSchema` compiles with `z.fromJSONSchema(schema)` (requires `zod@^4.3.0`) and runs `.safeParse(value)`, returning `success(result.data)` or `failure(formattedIssues)` (catching schema conversion errors into `failure(...)`).
- **Repair retry loop** (in `runAgentCall.ts`):
  - `promptsInFlight` holds `callInput.sessionId` for the entire outer retry loop so no concurrent prompt interleaves between Turn 1 and repair turns; each attempt runs its own `stream.beginCall()` / `emit({ kind: 'start', ... })` / `runDescriptorCleanup(...)` / `stream.finishCall()` / `emitEnd()` / `recordCall()` cycle.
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
- One shared helper `runDescriptorCleanup(descriptor, logger)` in `processRunner.ts` is called inside `finally` by both `runAgentCall` (after each attempt's `runRuntimeBinary` settles, before returning and before any repair retry turn starts) and `runShell` (when passed a `CommandDescriptor`), across normal exit, non-zero exit, timeout, abort, or spawn error.
- Errors thrown by `cleanup` are logged via `logger?.warn(...)` and never mask the process outcome or abort.

### 4. Preset wiring (all 7 presets)

No `supportsAnswerSchema` capability flag is added; each adapter owns how `answerSchema` reaches its harness.

| Preset | When `answerSchema` is set |
| --- | --- |
| `claude-code` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. Updates `extractAnswer` so when the last `type === 'result'` event has `structured_output !== undefined`, it unconditionally returns `JSON.stringify(event.structured_output)` before falling back to `event.result` (also supporting `--json-schema` passed via `extraArgs`). |
| `codex` | Writes `JSON.stringify(answerSchema)` to a unique file in `os.tmpdir()`, passes `--output-schema`, `schemaPath` before `resume`, and returns `cleanup` removing that file (`rm(schemaPath, { force: true })`). |
| `antigravity` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. |
| `grok` | Passes `--json-schema`, `JSON.stringify(answerSchema)`. |
| `copilot` | Appends schema instructions to `trimmedPrompt` via shared `./utils/appendAnswerSchemaPrompt.js`. |
| `deepseek-harness` | Appends schema instructions to `trimmedPrompt` via shared `./utils/appendAnswerSchemaPrompt.js`. |
| `opencode` | Appends schema instructions to `trimmedPrompt` via shared `./utils/appendAnswerSchemaPrompt.js`. |

## Technical approach

1. `@lumpcode/core` types: add `packages/core/src/types/AnswerFormat.ts` (`StandardJsonSchema`, `AnswerFormat`, `JsonSchemaValidatorFn`), update `Agent.ts` (`AgentResult<T>`, `PromptOptions.answerFormat`, internal `BasePromptOptions`, 3 typed `prompt` overloads, `CreateAgentInput.runAgentCall` returning `Promise<AgentResult<unknown>>`) and `AgentCommand.ts` (`answerSchema`, `cleanup`).
2. `@lumpcode/core` runtime & DI: add `packages/core/src/helpers/createWorkflowRuntime/answerFormat.ts` (normalization, JSON + fence parsing, Standard Schema + injected `validateJsonSchema` dispatch, repair prompt builder), add `runDescriptorCleanup` to `processRunner.ts`, wire `cleanup` and repair retries in `runAgentCall.ts`, call `runDescriptorCleanup` in `runShell` (`main.ts`), forward `validateJsonSchema` through `RunLumpInput` → `runContextList` → `CreateWorkflowRuntimeInput` → `runAgentCall`, and forward `answerFormat` in `defaultAgent.ts`.
3. `@lumpcode/cli` & `@lumpcode/cli-types`: bump `zod` to `^4.3.0` in `packages/apps/cli/package.json`, add `packages/apps/cli/src/utils/validateJsonSchema/` wrapping `z.fromJSONSchema`, inject it in `jsConfigToRunLumpInput/main.ts` and `createFollowupInput/contexts.ts`, forward `answerFormat` in `createCliAgent/main.ts` and reject `answerFormat` in `createCliAgent/helpers.ts` `validateSessionOptions` (moving a small helper out of `createCliAgent/main.ts` to stay under 300 effective lines), and re-export `AnswerFormat` and `StandardJsonSchema` from `@lumpcode/cli-types`.
4. Presets: add `packages/apps/cli/src/presets/commands/utils/appendAnswerSchemaPrompt.js` and update all 7 preset files (plus `claude-code.js` `structured_output` extraction and `codex.js` temp file + `cleanup`).
5. `@lumpcode/recipes`: update `packages/recipes/src/kit/mustSucceed/main.ts` to constrain `R extends { succeeded: boolean; output: unknown; error?: string }`, return `R & { succeeded: true }`, and include `result.error` when present; update `packages/recipes/src/kit/kit.types.test.ts` accordingly.
6. Docs: update `DOCS/author/workflows.md`, `DOCS/author/agents.md`, `DOCS/config/types.md`, and `DOCS/examples/building-blocks.md`.
7. Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/core`)**:
  - `packages/core/src/helpers/createWorkflowRuntime/answerFormat.unit.test.ts`: normalization (non-plain-object rejection, invalid `retries` rejection, Zod-like objects lacking `~standard.jsonSchema`, plain JSON Schema without injected `validateJsonSchema` throwing up front), Standard JSON Schema v1 sync/async validation + transform output + `issues[].path` formatting, injected `validateJsonSchema` success/failure path, markdown code-fence stripping (and non-extraction from prose), repair retry loop (recovers on retry 1/2, stops on `retries: 0`, preserves raw last answer in `output` + `error` on exhaustion or remaining `timeoutMillis <= 0`, no retry on non-zero exit/timeout/abort, skipped `descriptor == null` returns `succeeded: false` with `error` and no retry, per-attempt start/end/history events under outer `promptsInFlight`), and `CommandDescriptor.cleanup` firing via `runDescriptorCleanup` in both `runAgentCall` and `runShell` on exit, non-zero exit, timeout, abort, and swallowing cleanup errors with a warning.
  - `packages/core/src/types/AgentCommand.types.test.ts`: type checks `AgentResult<T>`, `StandardJsonSchema` inference (with `Record<string, unknown>` `jsonSchema.input` return), plain `JsonObject` + explicit `prompt<T>()`, default `JsonValue` for unannotated `JsonObject`, typed `PromptOptions` variable overload, and `@ts-expect-error` rejecting `answerFormat` on `agent.session()`.
- **Unit (`@lumpcode/cli`)**:
  - `packages/apps/cli/src/utils/validateJsonSchema/unit.test.ts`: verifies Zod-backed `validateJsonSchema` (`z.fromJSONSchema`) on valid/invalid plain JSON Schemas, formatted path errors, malformed schema handling, and end-to-end compatibility with a real Zod ≥4.3 `~standard.jsonSchema` object.
  - `packages/apps/cli/src/presets/commands/answerSchema.unit.test.ts`: verifies native flags on `claude-code` (`--json-schema`), `codex` (`--output-schema <tmpfile>` before `resume` + `cleanup` deletes the file), `antigravity` (`--json-schema`), `grok` (`--json-schema`), prompt suffix on `copilot` / `deepseek-harness` / `opencode`, and `claude-code` `extractAnswer` preferring `structured_output` whenever present.
  - `packages/apps/cli/src/utils/createCliAgent/unit.test.ts`: verifies `answerFormat` forwards to `runAgentCall` on `prompt()` and is rejected at runtime on `agent.session()`.
- **Unit (`@lumpcode/recipes`)**:
  - `packages/recipes/src/kit/mustSucceed/unit.test.ts`: verifies narrowed return type (`output: T`) for `AgentResult<T>`, preserved `ShellResult & { succeeded: true }` return type, and thrown message includes `result.error` alongside `result.output`.
  - `packages/recipes/src/kit/kit.types.test.ts`: updates the `mustSucceed(shellResult)` type assertion to `ShellResult & { succeeded: true }`.
- **Full validation**:
  - `npm run build`, `npm run check-types`, `npm run lint`, unit tests (`@lumpcode/core`, `@lumpcode/cli`, `@lumpcode/recipes`), and `npm run test:e2e:ci -w=@lumpcode/cli`.

## Docs updates

- `packages/apps/cli/DOCS/author/workflows.md`: document `answerFormat` (plain JSON Schema and Standard JSON Schema / Zod ≥4.2, `{ schema, retries }`, failure `output` + `error`, and `mustSucceed` narrowing).
- `packages/apps/cli/DOCS/author/agents.md`: document `answerSchema`, `cleanup`, a 1-line template literal example for custom commands without a native schema flag, and a native vs prompt-fallback table for the 7 presets.
- `packages/apps/cli/DOCS/config/types.md`: update `AgentResult<T>`, `PromptOptions`, `SessionOptions`, `AgentCommandInput`, `CommandDescriptor`, and add `StandardJsonSchema` and `AnswerFormat`.
- `packages/apps/cli/DOCS/examples/building-blocks.md`: update the triage example to show structured `answerFormat` (or clean `output`).

## Acceptance criteria

- `prompt(text, { answerFormat })` with a Standard JSON Schema v1 (Zod ≥4.2, Valibot, ArkType) infers `T` on `res.output` when `res.succeeded === true`, with zero `zod` or new runtime dependency in `@lumpcode/core`.
- `prompt<T>(text, { answerFormat: jsonSchema })` validates against the plain JSON Schema via the injected `validateJsonSchema` (wired automatically by `@lumpcode/cli` for workflows and followups via `z.fromJSONSchema`) and narrows `res.output` to `T` when `res.succeeded === true`.
- `answerFormat` on `agent.session()` is rejected at compile time (and at runtime in `createCliAgent`).
- On exit-`0` parse or schema mismatch, `prompt()` runs up to `retries` (default `2`) in-session repair turns and, if still invalid (or remaining `timeoutMillis <= 0`), returns `{ succeeded: false, output: <raw last answer>, error: <validation reason>, exitCode: 0, timedOut: false }`; skipped commands (`descriptor == null`) return `{ succeeded: false, output: '', error: ..., exitCode: 0, timedOut: false }` without retry; non-zero exit, timeout, and abort never trigger repair retries.
- `claude-code`, `codex` (with `cleanup` deleting its `os.tmpdir()` schema file in `finally`, and `runShell` also honoring `CommandDescriptor.cleanup`), `antigravity`, and `grok` pass their native CLI schema flag; `copilot`, `deepseek-harness`, and `opencode` append schema instructions via `appendAnswerSchemaPrompt.js`; `claude-code` `extractAnswer` reads `structured_output` whenever present on `result`.
- `mustSucceed` constrains `R extends { succeeded: boolean; output: unknown; error?: string }`, narrows its return to `R & { succeeded: true }` (so `AgentResult<T>` gives `output: T` and `ShellResult` stays `ShellResult & { succeeded: true }`), and includes `result.error` when throwing.
- `npm run build`, `npm run check-types`, `npm run lint`, unit tests across touched packages, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
