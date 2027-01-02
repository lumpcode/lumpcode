# Learnings

## Expected

`desc.yml` stages `testImpl` → `impl`. This stage adds skipped tests for call-only `answerFormat` on `prompt()` (plain JSON Schema checked through an injected `validateJsonSchema`, or a Standard JSON Schema v1), typed `AgentResult<T>`, in-session repair retries, `CommandDescriptor.cleanup`, preset wiring (native flag on claude-code/codex/antigravity/grok, prompt suffix on copilot/deepseek-harness/opencode), and a narrowed `mustSucceed`. `expect-test.yml` lists 7 test files (estimates: core runtime +230, core types +50, CLI validator +70, presets +160, createCliAgent +35, mustSucceed +35, `kit.types.test.ts` ±1). There is no `testPlan.md`.

**impl stage.** `requirements.md` and `expect.yml` ask for 31 files: new core `AnswerFormat.ts` types and `answerFormat.ts` runtime helper; `AgentResult<T>` as a union on `succeeded`; `PromptOptions.answerFormat` with an internal `BasePromptOptions` for session options; 3 `prompt` overloads; `answerSchema` and `cleanup` on the command types; repair retries and per-attempt cleanup in `runAgentCall.ts`; `validateJsonSchema` passed from `runLump` down to `createWorkflowRuntime`; a Zod-backed CLI validator injected for workflows and followups; all 7 presets; `cli-types` re-exports; `mustSucceed`; 4 docs pages. It also asks to unskip every test from the testImpl stage.

## Landed

Working tree only. The marker commit for this stage does not exist yet.

**testImpl stage.** All new cases are `describe.skip` / `it.skip`.

- `packages/core/src/helpers/createWorkflowRuntime/answerFormat.unit.test.ts` (new, +423). Drives `createWorkflowRuntime` with real `node -e` processes. Covers: up-front rejection (non-object, bad `retries`, `~standard` without `jsonSchema`, plain schema without `validateJsonSchema`) before any command runs; sync and async Standard Schema validation with the transformed value returned; `jsonSchema.input({ target: 'draft-2020-12' })` called once and passed as `answerSchema`; fence stripping, with no extraction from prose; dispatch to the injected validator; `issues[].path` formatted as `meta.tag: …`; a repair turn in the same session, with the prompt text, schema, labels `… (format retry 1/2)`, and one start/end/history entry plus cleanup per attempt; exhaustion for `retries` undefined/1/0, keeping the raw `output` and setting `error`; no repair after a non-zero exit, timeout, or abort, or when the budget is spent; a skipped descriptor returning `succeeded: false`; `promptsInFlight` held between attempts. `cleanup` is tested on exit 0, non-zero exit, timeout, and abort; for `runShell` on success and failure; and a throwing cleanup is logged as a warning without changing the result.
- `packages/core/src/types/AgentCommand.types.test.ts` (+61). Two in-memory `semanticErrors` probes. One checks that `T` is inferred from `StandardJsonSchema<T>` and from a Zod-like object literal, `prompt<T>()` with a plain schema, the `JsonValue` default, `AgentResult === AgentResult<string>`, the `AgentResult<unknown>` overload for a typed `PromptOptions` variable, `Parameters<Agent['prompt']>[1]`, and a `timedOut: true` success being an error. The other checks that `answerFormat` is rejected on `agent.session()`.
- `packages/apps/cli/src/utils/validateJsonSchema/{main,index}.ts` (new stub that throws `not implemented`) and `unit.test.ts` (+47). Covers valid data, dotted-path issues, an unconvertible schema returning a failure instead of throwing, and a schema emitted by real Zod `~standard.jsonSchema` round-tripping.
- `packages/apps/cli/src/presets/commands/answerSchema.unit.test.ts` (new, +89). Checks the `--json-schema` pair on claude-code/antigravity/grok; for codex, a unique `os.tmpdir()` file passed with `--output-schema` before `resume`, which `cleanup` deletes; the schema appended to the prompt on copilot/deepseek-harness/opencode; and claude-code `extractAnswer` preferring `structured_output`, including `null`.
- `packages/apps/cli/src/utils/createCliAgent/unit.test.ts` (+25/−3). The `openAgent` stub now records `answerFormat`. A new skipped case checks that it is forwarded from `agent.prompt()` and `session.prompt()` and rejected at runtime on `agent.session()`.
- `packages/recipes/src/kit/mustSucceed/unit.test.ts` (+34). Checks that the thrown message includes `result.error`, plus a recipes `semanticErrors` probe for `R & { succeeded: true }` narrowing on `AgentResult<T>` and `ShellResult`.

Unskipped in a scratch run, every new case failed only because the implementation is missing. With the cases skipped, the core, CLI, and recipes suites, `check-types`, and `lint` pass.

**impl stage.** All 31 files in `expect.yml` changed. The testImpl cases are unskipped, and the 1-line `kit.types.test.ts` assertion is now `ShellResult & { succeeded: true }`. `npm run build`, `check-types`, `lint`, the core/recipes/CLI unit suites (453/186/2147 passed), and `test:e2e:ci -w=@lumpcode/cli` pass.

- Core types: `types/AnswerFormat.ts` (new, +38) and the barrel export (+1). `types/AgentCommand.ts` (+4): `cleanup` and `answerSchema`. `types/Agent.ts` (+28/−12): the `AgentResult<T>` union, `PromptOptions.answerFormat`, unexported `BasePromptOptions` as the base of both session option interfaces, the 3 overloads written inline on `AgentSession` and `Agent`, and `runAgentCall` taking `answerFormat` and returning `AgentResult<unknown>`.
- Core runtime: `createWorkflowRuntime/answerFormat.ts` (new, +123): `normalizeAnswerFormat`, `parseAndValidateAnswer`, `buildRepairPrompt`. `runAgentCall.ts` (+75/−26): a `runAttempt` per process (command, start event, run, `runDescriptorCleanup` in `finally`, end event, history), a `runFormatted` repair loop, and `promptsInFlight` held around both. `processRunner.ts` (+13): `runDescriptorCleanup`. `main.ts` (+7): `validateJsonSchema` input, and cleanup in `runShell`. `defaultAgent.ts` (+5/−4): forwards `answerFormat`. `validateJsonSchema` is passed through `runLump/main.ts` (+5/−1), `runContextList/main.ts` (+3), and `contextWorkflow.ts` (+3).
- CLI: `validateJsonSchema/main.ts` (+18/−8) uses `z.fromJSONSchema` + `safeParse`, with dotted-path issues and conversion errors returned as `failure`. It is injected in `jsConfigToRunLumpInput/main.ts` (+2) and `createFollowupInput/contexts.ts` (+2). `createCliAgent/helpers.ts` (+30/−1) gains `promptCallInput`, moved out of `main.ts` (+5/−16), and `validateSessionOptions` now rejects `answerFormat`. `cli-types/src/types.ts` (+2).
- Presets: `utils/appendAnswerSchemaPrompt.js` (new, +15). `claude-code.js` (+5/−1), `antigravity.js` (+2), `grok.js` (+2): `--json-schema`; claude-code also reads `structured_output`. `codex.js` (+11): temp schema file, `--output-schema` before `resume`, and `cleanup`. `copilot.js`, `deepseek-harness.js`, `opencode.js` (+4/−1 each): prompt suffix.
- Recipes: `mustSucceed/main.ts` (+11/−8).
- Docs: `author/workflows.md` (+23/−1, new "Structured answers" section and updated kit row), `author/agents.md` (+25, "Structured answers" with the custom-command example and preset table), `config/types.md` (+24/−8), `examples/building-blocks.md` (+5/−5, the triage prompt uses `answerFormat`).

## Gap

**testImpl stage.**

- `packages/recipes/src/kit/kit.types.test.ts` is not changed. Recipes `tsconfig` includes `*.types.test.ts` in `check-types`, so switching the assertion to `ShellResult & { succeeded: true }` now would turn the build red. `impl` must make that 1-line edit. The narrowing is already pinned by the skipped probe in `mustSucceed/unit.test.ts`.
- The core runtime file is 423 lines against the +230 estimate. The two describe setups and the scripted-command and Standard Schema fixtures account for most of the difference. No case repeats another.
- There is no stub for core `answerFormat.ts`. The tests go through the public `createWorkflowRuntime`, so `normalizeAnswerFormat`, `parseAndValidateAnswer`, and `buildRepairPrompt` keep the signatures `impl` chooses.

**impl stage.**

- One file outside `expect.yml` changed: `packages/recipes/src/recipes/featureBacklog/main.integration.test.ts` (+1/−1). Its stub `createAgent` returned `{ succeeded: true, timedOut: false }` from an untyped arrow, which widens to `boolean`. That no longer fits the `AgentResult` union, so `check-types` failed. The fix adds `as const` to both fields. Any outside code that builds an `AgentResult` literal without a contextual type hits the same break.
- Line counts match the estimates closely. The largest differences: `createCliAgent/helpers.ts` +30 against +20, because the whole `runAgentCall` input builder moved there, not just a small helper; `claude-code.js` +5 against +14; `codex.js` +11 against +24; `runAgentCall.ts` −26 against −10, because the single-call body became `runAttempt`.
- Prepare and finish runtimes (`runContextList/lifecycleHooks.ts`) do not get `validateJsonSchema`. They expose only `shell`, not `agent`, so there is nothing to pass it to.

## Adjustments

- Remaining budget: the test "does not start a repair turn once the call timeoutMillis is spent" delays inside `commandFn`. It assumes the budget runs from the start of the `prompt()` call, including command building, not only while the process runs. The impl sets the deadline when `runFormatted` starts. Turn 1 gets the full `timeoutMillis`, and each repair turn gets `deadline − now`.
- The skipped `agent.session({ answerFormat })` type probe already passes today, because an excess property is rejected. It guards `BasePromptOptions` against regressions; it is not a red test.
- Runtime error messages the requirements leave open are matched loosely: `/answerFormat/`, `/retries/`, `/validateJsonSchema/`, `/Standard JSON Schema v1.*plain JSON Schema/`. The skipped-prompt `error` string is matched exactly, as the requirements give it.
- The overloads are written inline as methods on `AgentSession` and `Agent`, not as a shared call-signature interface assigned to a `prompt` property. Methods keep bivariant parameter checking, so existing hand-written agents and stubs still fit. Implementations (`defaultAgent.ts`, `createCliAgent/main.ts`) assign one function cast to `AgentSession['prompt']` / `Agent['prompt']`.
- `normalizeAnswerFormat` runs before the `promptsInFlight` check, so an invalid format throws without touching the session lock.
- Checked with real Zod 4.6: `agent.prompt(text, { answerFormat: z.object(...) })` infers `output` from the schema.

## Review

Problems found and fixed:

- **Callable Standard Schemas were rejected.** `normalizeAnswerFormat` checked `isPlainObject` on both the format and the unwrapped schema, so a `typeof === 'function'` value carrying `~standard` threw "answerFormat must be …". ArkType types are callable, so the ArkType support the spec promises did not work. Cause: ambiguous spec. "Reject non-plain-object values" conflicts with its own ArkType support. Fix: `isSchemaObject` in `answerFormat.ts` also accepts a function with `~standard`. Test: "accepts a callable Standard Schema …, bare or wrapped" fails without the fix.
- **Nothing tested that a repair turn gets only the remaining `timeoutMillis`.** The existing repair-timeout test still passed when the repair turn got the full budget again. Cause: test gap. Fix: "gives a repair turn only the rest of the call timeoutMillis" delays the first command by 800 ms with `timeoutMillis: 1500` and checks that the call ends before 2000 ms. It fails (about 2400 ms) when `attempt.timeoutMillis` is reset to the full value.
- Stale testImpl casts (`as CommandDescriptor`, `as Partial<CreateWorkflowRuntimeInput>`, and the `answerSchema` cast on the command input) were removed from the core runtime test, now that the types carry `cleanup`, `answerSchema`, and `validateJsonSchema`.

Checked and sound:

- Crash, timeout, and signal: cleanup runs in `finally` for every attempt and in `runShell`, covering exit, non-zero exit, timeout, abort, and spawn or `commandFn` error (`runAgentCall.ts` `runAttempt`, `main.ts` `runShell`). A kill -9 can leak only codex's `os.tmpdir()` schema file, which the spec accepts by scoping cleanup to `finally`.
- Abort between attempts: `runFormatted` checks `signal.aborted` before a repair turn and returns the exhausted-mismatch result. It does not throw. This follows the spec's retry condition word for word. An abort during an attempt still throws `AbortError` after cleanup.
- Session lock: `promptsInFlight` is held across Turn 1 and every repair turn. `normalizeAnswerFormat` throws before the lock is taken. Both are tested.
- Outside code: `trackAgent` (followups) forwards all prompt args. Recipes call `session.prompt(text)` without `answerFormat`. Prepare and finish runtimes have no agent. `.lumpcode/` lumps are pinned to a nightly. No other `AgentResult` builders break the union beyond the `featureBacklog` test fixed in impl.
- Test signal: no constant-mirroring or duplicate tests. Every case drives the public `createWorkflowRuntime`, real presets, or real Zod.
- Spec coverage: all 31 `expect.yml` files and the 7 test files are present. Nothing extra except the `featureBacklog` fixture cast.
- Simplification: `runAttempt`/`runFormatted`, `processResult`, and `runDescriptorCleanup` each carry one spec guarantee; nothing can be deleted.
- Parameter drilling: `validateJsonSchema` is threaded `runLump → runContextList → runContextWorkflow → createWorkflowRuntime → runAgentCall`. The spec requires this injection because core has no Zod and no source it could read the validator from.
