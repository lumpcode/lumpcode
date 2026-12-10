# Requirements: Agent command module

| Field | Value |
| --- | --- |
| **Backlog** | `agent-command-module` · priority **22** · feature |
| **Order** | `remove-steps` → **`agent-command-module`** → `lean-api` → `lump-sessions` → `followup` |
| **Release** | 0.12.0 (breaking), with `remove-steps` and `lean-api` |
| **Decided** | 2026-12-09/10, grilled with `remove-steps` |
| **Packages** | `@lumpcode/core` (`CommandFn` replaced, `Agent`), `@lumpcode/cli` (presets, command module loading, `createCliAgent`, transcripts), `cli-types` / `cli-utils` (exports), docs |

## Problem statement and motivation

Once steps are gone, a command module is only the agent's adapter, but its contract still carries the step era:

1. `CommandFn` takes `stepVariables` (the untyped channel the workflow runtime uses for per-call `model`, `extraArgs`, `permissions`: `layerStepVariables` in `createWorkflowRuntime`) and `contextRunState`.
2. `sessionId` is optional because a step called the command with no session; every preset falls back to `resolvePresetChatSession`, which builds a session from `contextRunState`.
3. Preset-specific settings (`agentPermissions`, `outputDetail`) are read from `lumpVariables` and `stepVariables`, untyped.

lean-api's `agent-config` then adds `agent: { command, model, extraArgs, options }`. Defining the module side here, once, in its final shape, keeps `agent-config` to the config side.

## Goals

1. One type for an agent adapter, `AgentCommandModule<Options>`, with a typed `options`.
2. `sessionId` is always given; no preset resolves a session itself.
3. No `stepVariables`, `stepIndex` or `contextRunState` in the module's invocation input.

## Non-goals

- The `agent` config field and its local / project layers (`agent-config`, lean-api).
- The inputs of `setup` / `teardown` and where module session state lives (`remove-lifecycle-hooks`, lean-api). Their roles stay.
- Named sessions (`lump-sessions`).
- An alias of the old names (`CommandFn`, `CommandModule`).

## Proposed behavior and UX

```ts
export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
  command: (input: AgentCommandInput<Options>) => MaybePromise<CommandDescriptor | null | undefined | void>;
  createSession?: (input: { lumpVariables: LumpVariables; model?: string; workspacePath: string }) => Promise<SessionId>;
  setup?: SetupFn;              // unchanged role
  teardown?: TeardownFn;        // unchanged role
  presentOutput?: PresentOutputFnFactory;   // input loses stepVariables; reads outputDetail from options
}

export interface AgentCommandInput<Options extends JsonObject = JsonObject> {
  prompt: string;
  sessionId: SessionId;         // required
  model?: string;
  extraArgs?: string[];
  options: Options;             // permissions, outputDetail… typed by the module
  context: Context;
  lumpVariables: LumpVariables;
  projectRoot: string;
  workspacePath: string;
}
```

| Before | After |
| --- | --- |
| `CommandFn` (core), `CommandModule` (cli) | `AgentCommandInput` / the module's `command`, `AgentCommandModule` |
| `sessionId?` | `sessionId` required |
| `stepVariables.model ?? lumpVariables.model` in each preset | `input.model`, resolved once by the CLI |
| `resolveAgentPermissions({ lumpVariables, stepVariables })`, `outputDetail` lookups | `input.options.permissions`, `options.outputDetail`, typed per preset |
| `resolvePresetChatSession` | Deleted |
| `agent.session(fn)` taking a `CommandFn` | Takes an `AgentCommandModule` or its `command` |

Value sources until `agent-config` (precedence, first set wins): the per-call `agent.prompt` / `agent.session` options, then the lump's `lumpVariables` preset keys (`model`, `extraArgs`, `agentPermissions` → `options.permissions`, `outputDetail` → `options.outputDetail`). One CLI util owns this resolution; presets never read `lumpVariables` for agent settings.

## Technical approach

| Area | Change |
| --- | --- |
| `@lumpcode/core` types | Replace `CommandFn` with `AgentCommandInput` and the module's `command` type; `Agent.session` accepts the new shape; the workflow runtime passes `model`, `extraArgs`, `options` instead of `layerStepVariables` |
| CLI presets (`presets/commands/*.js`) and shared utils | Read `input.model`, `input.extraArgs`, `input.options`; drop `resolvePresetChatSession` |
| CLI module loading, `createCliAgent`, `liveStepOutput` / `resolveOutputDetail` | New module type; `outputDetail` from `options` |
| `cli-types` / `cli-utils` | Export `AgentCommandModule`, `AgentCommandInput`; drop `CommandFn` / `CommandModule` |

## Testing strategy

| Level | Covers |
| --- | --- |
| Unit | Option resolution precedence (per call over `lumpVariables`); each preset builds the same descriptor as today from the new input |
| Integration | A workflow with a custom `.lumpcode/commands/<name>.ts` module receives a typed `options` and a `sessionId` on every call |
| Type test | `options` is typed by the module in `AgentCommandModule<Options>` |
| E2E | Existing workflow E2E pass unchanged |

## Docs updates

| Document | Change |
| --- | --- |
| Custom command module docs (`DOCS/author`) | The new shape |
| `DOCS/reference/migrate-0-12.md` | Section: a custom command module moved to `AgentCommandModule` |

## Acceptance criteria

1. No `CommandFn`, `CommandModule`, `stepVariables` in a command input, or `resolvePresetChatSession` in the published packages.
2. Every preset reads `model`, `extraArgs` and `options` from its input only.
3. A call without a session id cannot reach a module (type and runtime).
4. Per-call options override the `lumpVariables` preset keys (test).
5. `npm run check-types`, package tests and `npm run test:e2e:ci` pass.
