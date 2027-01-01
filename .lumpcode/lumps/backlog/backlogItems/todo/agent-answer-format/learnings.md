# Learnings

## Expected

`desc.yml` stages `testImpl` → `impl`. This stage adds skipped tests for call-only `answerFormat` on `prompt()` (plain JSON Schema checked through an injected `validateJsonSchema`, or a Standard JSON Schema v1), typed `AgentResult<T>`, in-session repair retries, `CommandDescriptor.cleanup`, preset wiring (native flag on claude-code/codex/antigravity/grok, prompt suffix on copilot/deepseek-harness/opencode), and a narrowed `mustSucceed`. `expect-test.yml` lists 7 test files (estimates: core runtime +230, core types +50, CLI validator +70, presets +160, createCliAgent +35, mustSucceed +35, `kit.types.test.ts` ±1). There is no `testPlan.md`.

## Landed

Working tree only. The marker commit for this stage does not exist yet. All new cases are `describe.skip` / `it.skip`.

- `packages/core/src/helpers/createWorkflowRuntime/answerFormat.unit.test.ts` (new, +423). Drives `createWorkflowRuntime` with real `node -e` processes. Covers: up-front rejection (non-object, bad `retries`, `~standard` without `jsonSchema`, plain schema without `validateJsonSchema`) before any command runs; sync and async Standard Schema validation with the transformed value returned; `jsonSchema.input({ target: 'draft-2020-12' })` called once and passed as `answerSchema`; fence stripping, with no extraction from prose; dispatch to the injected validator; `issues[].path` formatted as `meta.tag: …`; a repair turn in the same session, with the prompt text, schema, labels `… (format retry 1/2)`, and one start/end/history entry plus cleanup per attempt; exhaustion for `retries` undefined/1/0, keeping the raw `output` and setting `error`; no repair after a non-zero exit, timeout, or abort, or when the budget is spent; a skipped descriptor returning `succeeded: false`; `promptsInFlight` held between attempts. `cleanup` is tested on exit 0, non-zero exit, timeout, and abort; for `runShell` on success and failure; and a throwing cleanup is logged as a warning without changing the result.
- `packages/core/src/types/AgentCommand.types.test.ts` (+61). Two in-memory `semanticErrors` probes. One checks that `T` is inferred from `StandardJsonSchema<T>` and from a Zod-like object literal, `prompt<T>()` with a plain schema, the `JsonValue` default, `AgentResult === AgentResult<string>`, the `AgentResult<unknown>` overload for a typed `PromptOptions` variable, `Parameters<Agent['prompt']>[1]`, and a `timedOut: true` success being an error. The other checks that `answerFormat` is rejected on `agent.session()`.
- `packages/apps/cli/src/utils/validateJsonSchema/{main,index}.ts` (new stub that throws `not implemented`) and `unit.test.ts` (+47). Covers valid data, dotted-path issues, an unconvertible schema returning a failure instead of throwing, and a schema emitted by real Zod `~standard.jsonSchema` round-tripping.
- `packages/apps/cli/src/presets/commands/answerSchema.unit.test.ts` (new, +89). Checks the `--json-schema` pair on claude-code/antigravity/grok; for codex, a unique `os.tmpdir()` file passed with `--output-schema` before `resume`, which `cleanup` deletes; the schema appended to the prompt on copilot/deepseek-harness/opencode; and claude-code `extractAnswer` preferring `structured_output`, including `null`.
- `packages/apps/cli/src/utils/createCliAgent/unit.test.ts` (+25/−3). The `openAgent` stub now records `answerFormat`. A new skipped case checks that it is forwarded from `agent.prompt()` and `session.prompt()` and rejected at runtime on `agent.session()`.
- `packages/recipes/src/kit/mustSucceed/unit.test.ts` (+34). Checks that the thrown message includes `result.error`, plus a recipes `semanticErrors` probe for `R & { succeeded: true }` narrowing on `AgentResult<T>` and `ShellResult`.

Unskipped in a scratch run, every new case failed only because the implementation is missing. With the cases skipped, the core, CLI, and recipes suites, `check-types`, and `lint` pass.

## Gap

- `packages/recipes/src/kit/kit.types.test.ts` is not changed. Recipes `tsconfig` includes `*.types.test.ts` in `check-types`, so switching the assertion to `ShellResult & { succeeded: true }` now would turn the build red. `impl` must make that 1-line edit. The narrowing is already pinned by the skipped probe in `mustSucceed/unit.test.ts`.
- The core runtime file is 423 lines against the +230 estimate. The two describe setups and the scripted-command and Standard Schema fixtures account for most of the difference. No case repeats another.
- There is no stub for core `answerFormat.ts`. The tests go through the public `createWorkflowRuntime`, so `normalizeAnswerFormat`, `parseAndValidateAnswer`, and `buildRepairPrompt` keep the signatures `impl` chooses.

## Adjustments

- Remaining budget: the test "does not start a repair turn once the call timeoutMillis is spent" delays inside `commandFn`. It assumes the budget runs from the start of the `prompt()` call, including command building, not only while the process runs.
- The skipped `agent.session({ answerFormat })` type probe already passes today, because an excess property is rejected. It guards `BasePromptOptions` against regressions; it is not a red test.
- Runtime error messages the requirements leave open are matched loosely: `/answerFormat/`, `/retries/`, `/validateJsonSchema/`, `/Standard JSON Schema v1.*plain JSON Schema/`. The skipped-prompt `error` string is matched exactly, as the requirements give it.
