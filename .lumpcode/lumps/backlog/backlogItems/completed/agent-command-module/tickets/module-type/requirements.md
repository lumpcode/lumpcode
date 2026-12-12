# Requirements: agent-command-module / module-type

| Field | Value |
| --- | --- |
| **Ticket** | `module-type` · priority **22** · stages `testImpl`, `impl` |
| **Depends on** | — |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions and types apply; this file does not restate them |
| **Scope contract** | [`expect-test.yml`](expect-test.yml) for `testImpl`, [`expect.yml`](expect.yml) for `impl` |

## Goal

The agent adapter in its final shape: a command gets `AgentCommandInput<Options>` with a required `sessionId` and a layered `model`, `extraArgs` and typed `options`, and nothing from the step era.

## Scope

- Core: `JsonValue` / `JsonObject`; `AgentCommandInput`, `AgentCommandFn`, `CommandDescriptor` replace `CommandFn`. `PromptOptions` / `SessionOptions` / `AgentSession` generic over `Options`, `options` replaces `permissions`, `AgentPermissions` deleted. `agent.session` accepts a command function or any `{ command }` object and infers `Options`. The runtime layers call → session (`options` per top-level key) and records `model` / `extraArgs` / `options` on prompt history entries and the `start` event.
- CLI: `resolveAgentCallSettings` is the one util that adds the lump level (`lumpVariables.model`, `extraArgs`, `agentPermissions` → `options.permissions`, `outputDetail` → `options.outputDetail`). `AgentCommandModule<Options>` (CLI type) replaces `CommandModule`. `createCliAgent`, module loading and the transcript use them.
- Presets and their test fixture copies read `sessionId`, `model`, `extraArgs`, `options` from their input only; `setup` returns `{ sessionId }`. `resolvePresetChatSession`, `initialPresetChatRunState`, `resolveAgentPermissions` deleted.
- `cli-types`: export `AgentCommandModule`, `AgentCommandInput`, `AgentCommandFn`, `JsonValue`, `JsonObject`; drop `CommandModule`, `CommandFn`, `AgentPermissions`; `defineCommand` / `defineCommandModule` generic over `Options`.

## Out of scope

- `StepVariables`, the `SV` generic, the workflow history entry's `stepVariables` field and the cli-utils preset types (`result-variables`).
- Docs (`docs`).
- The inputs of `setup` / `teardown` (lean-api).

## Acceptance criteria

1. `testImpl`: the tests in `expect-test.yml` exist and fail only for the missing implementation.
2. Per-call options override session and lump-level values per top-level key (test, core and CLI).
3. Each preset builds today's descriptor from the new input (test).
4. A custom `.lumpcode/commands/<name>.ts` module receives a `sessionId` and typed `options` on every call (integration test).
5. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
