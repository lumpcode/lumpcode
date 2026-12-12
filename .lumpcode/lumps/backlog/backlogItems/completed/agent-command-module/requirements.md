# Requirements: Agent command module

| Field | Value |
| --- | --- |
| **Backlog** | `agent-command-module` · priority **22** · feature, tickets under `tickets/` |
| **Order** | `remove-steps` → **`agent-command-module`** → `lean-api` → `lump-sessions` → `followup` |
| **Release** | 0.12.0 (breaking), with `remove-steps` and `lean-api` |
| **Decided** | 2026-12-09/10, grilled with `remove-steps`; 2026-12-11: `StepVariables` removal folded in, `permissions` leaves the agent API for typed `options` |
| **Packages** | `@lumpcode/core` (`CommandFn` replaced, `Agent`, `JsonObject`, `StepVariables` removed), `@lumpcode/cli` (presets, command module loading, `createCliAgent`, transcripts), `cli-types` / `cli-utils` (exports, preset types), `@lumpcode/recipes` (generic rename), this repo's `.lumpcode/`, docs |

## Problem statement and motivation

Once steps are gone, a command module is only the agent's adapter, but its contract still carries the step era:

1. `CommandFn` takes `stepVariables` (the untyped channel the workflow runtime uses for per-call `model`, `extraArgs`, `permissions`: `layerStepVariables` in `createWorkflowRuntime` and again in `createCliAgent`) and `contextRunState`.
2. `sessionId` is optional because a step called the command with no session; every preset falls back to `resolvePresetChatSession`, which builds a session from `contextRunState`.
3. Preset-specific settings (`agentPermissions`, `outputDetail`) are read from `lumpVariables` and `stepVariables`, untyped. `PromptOptions.permissions` is a fixed key of the generic agent API, though only some presets understand permissions, and a custom module cannot take its own keys per call.
4. The `StepVariables` name and the `SV` type parameter still run through every public signature (`WorkflowFn`, `WorkflowResult`, `HistoryEntry`, `ContextResult`, `RunLumpInput`, `LumpJsConfig`, recipes, `defineConfig`), and cli-utils still exports `*PresetStepVariables` / `PresetSessionStepVariables` (`newChat`, `chatIdIndex`), which only `resolvePresetChatSession` reads. The one real use of `SV` is typing the workflow result's `variables`.

lean-api's `agent-config` then adds `agent: { command, model, extraArgs, options }`. Defining the module side here, once, in its final shape, keeps `agent-config` to the config side.

## Goals

1. One type for an agent adapter, `AgentCommandModule<Options>`, with a typed `options`.
2. `sessionId` is always given; no preset resolves a session itself.
3. No `stepVariables`, `stepIndex` or `contextRunState` in the module's invocation input.
4. `permissions` is no longer part of the agent API. A preset or custom module that handles permissions declares them in its `Options`; per call, an author passes `options`.
5. No `StepVariables` anywhere in the published packages. The type parameter that typed the workflow result's `variables` is `RV extends JsonObject`, the name lean-api's `WorkflowResult` contract uses.

## Non-goals

- The `agent` config field and its local / project layers (`agent-config`, lean-api). Typing `options` for a preset **tag** or for the default `agent.prompt()` comes from there (the lump's `agent` decides the type).
- Removing the preset keys of `lumpVariables` (`agent-config`). Here they stay a source, read by one CLI util.
- The inputs of `setup` / `teardown` and where module session state lives (`remove-lifecycle-hooks`, lean-api). Their roles stay.
- Named sessions (`lump-sessions`).
- An alias of the old names (`CommandFn`, `CommandModule`, `StepVariables`, `PromptOptions.permissions`).
- The history file format (`history-and-transcripts`, parked). Entries change fields, not format.

## Proposed behavior and UX

### Module side

```ts
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
  command: (input: AgentCommandInput<Options>) => MaybePromise<CommandDescriptor | null | undefined | void>;
  createSession?: (input: { lumpVariables: LumpVariables; model?: string; workspacePath: string }) => Promise<SessionId>;
  setup?: SetupFn;              // unchanged role; presets return { sessionId } only
  teardown?: TeardownFn;        // unchanged role
  presentOutput?: PresentOutputFnFactory<Options>;   // input: options instead of stepVariables
}

export interface AgentCommandInput<Options extends JsonObject = JsonObject> {
  prompt: string;
  sessionId: SessionId;         // required
  model?: string;
  extraArgs?: string[];
  options: Partial<Options>;    // permissions, outputDetail… typed by the module; {} when none set
  context: Context;
  lumpVariables: LumpVariables;
  projectRoot: string;
  workspacePath: string;
}
```

`AgentCommandModule` is a CLI type (`cli-types`), as `CommandModule` is today: `presentOutput` and `OutputDetail` stay out of core. Core owns `AgentCommandInput<Options>`, `AgentCommandFn<Options>` (the module's `command`) and `CommandDescriptor`; its `agent.session` accepts a command function or any `{ command }` object, so a module passes structurally and its `Options` are inferred.

Each preset's `Options` type is exported from cli-utils: `<Preset>PresetOptions = { permissions?: <Preset>AgentPermissions; outputDetail?: OutputDetail }` (the permission types exist today; Cursor's `cursorConfigDir` and Copilot's `writablePaths` / `denyShell` stay inside `permissions`).

### Caller side

```ts
export interface PromptOptions<Options extends JsonObject = JsonObject> {
  model?: string;
  extraArgs?: string[];
  options?: Partial<Options>;   // replaces permissions
  timeoutMillis?: number;
  label?: string;
}
export interface SessionOptions<Options extends JsonObject = JsonObject> extends PromptOptions<Options> {
  sessionId?: SessionId;
}
export interface AgentSession<Options extends JsonObject = JsonObject> {
  readonly command: string;
  readonly sessionId: SessionId;
  prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>;
}
// AgentCommand = string | AgentCommandModule<any> | AgentCommandModule<any>['command']
// agent.session(module) infers Options from the module; a tag gives JsonObject
// unless the author writes agent.session<ClaudeCodePresetOptions>('claude-code').
```

### Layering

Per field, first set wins: the call, then the session, then the lump level. `options` layers **per top-level key**: a call that sets only `outputDetail` keeps the session's or lump's `permissions`; a key that is set replaces that key's whole value (no deep merge).

- Core's own agent (no host `createAgent`) layers call → session only. Core reads no `lumpVariables` key for agent settings.
- The CLI adds the lump level until `agent-config`: `lumpVariables.model`, `lumpVariables.extraArgs`, `lumpVariables.agentPermissions` → `options.permissions`, `lumpVariables.outputDetail` → `options.outputDetail`. **One CLI util owns this resolution**; `createCliAgent` and the transcript's `outputDetail` lookup use it. Presets never read `lumpVariables` for agent settings.

### Before / after

| Before | After |
| --- | --- |
| `CommandFn` (core), `CommandModule` (cli), `defineCommand` / `defineCommandModule<V, SV>` | `AgentCommandModule<Options>`, `AgentCommandInput<Options>`; `defineCommand<Options>` / `defineCommandModule<Options>` |
| `sessionId?` | `sessionId` required |
| `stepVariables.model ?? lumpVariables.model` in each preset | `input.model`, resolved once |
| `resolveAgentPermissions({ lumpVariables, stepVariables })`, `outputDetail` lookups | `input.options.permissions`, `options.outputDetail`, typed per preset |
| `PromptOptions.permissions`, `AgentPermissions` (core) | `PromptOptions.options`; `AgentPermissions` deleted |
| `resolvePresetChatSession`, `initialPresetChatRunState`, preset `setup` returning `contextRunState` | Deleted; preset `setup` returns `{ sessionId }` |
| `agent.session(fn)` taking a `CommandFn` | Takes an `AgentCommandModule` or its `command` |
| `stepVariables` on `HistoryEntry` and the `start` `CommandOutputEvent` | The resolved `model`, `extraArgs`, `options` of that prompt call, each only when set |
| `StepVariables`, `SV extends StepVariables` | Deleted; `RV extends JsonObject` where `SV` typed `WorkflowResult.variables` (`WorkflowResult`, `WorkflowFn`, `HistoryEntry`, `ContextResult`, `RunLumpInput`, `LumpJsConfig`, `defineConfig`, `Recipe`, recipe factories, this repo's template and lumps) |
| `*PresetStepVariables`, `PresetSessionStepVariables` (cli-utils) | Deleted; `*PresetOptions` added; `*PresetLumpVariables` stay until `agent-config` |

## Technical approach

| Area | Change |
| --- | --- |
| `@lumpcode/core` types | Add `JsonValue` / `JsonObject`. Replace `CommandFn` with `AgentCommandFn` / `AgentCommandInput`; `CommandDescriptor` stays. `PromptOptions` / `SessionOptions` / `AgentSession` generic over `Options`; `Agent.session` accepts a module or its `command`. `CreateAgentInput.runAgentCall` takes `model`, `extraArgs`, `options` instead of `stepVariables`. Delete `StepVariables`, `AgentPermissions`; rename `SV` to `RV extends JsonObject` |
| `createWorkflowRuntime` | No `layerStepVariables`; passes the layered `model`, `extraArgs`, `options` to the module; history and `start` event carry them |
| CLI presets (`presets/commands/*.js`, the `jsConfigToRunLumpInput` fixture copies) | Read `input.model`, `input.extraArgs`, `input.options` only; drop `resolvePresetChatSession` (and its test), `resolveAgentPermissions`; `resolvePresetExtraArgs` validates `input.extraArgs` only |
| CLI module loading, `createCliAgent`, `liveStepOutput` / `resolveOutputDetail` | New module type; the one lump-level resolution util; `outputDetail` from `options` |
| `cli-types` / `cli-utils` | Export `AgentCommandModule`, `AgentCommandInput`, `JsonObject`, `<Preset>PresetOptions`; drop `CommandFn`, `CommandModule`, `StepVariables`, `*PresetStepVariables`, `PresetSessionStepVariables` |
| Recipes, `.lumpcode/` | `SV` → `RV`; `CursorPresetStepVariables` arguments removed |

## Tickets

Consumers move with the API they use; no bridge.

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `module-type` | 22 | — | Module side, caller side, layering, presets, `createCliAgent`, transcripts, history / event fields, cli-types exports; tests below |
| `result-variables` | 23 | `module-type` | `StepVariables` deleted, `SV` → `RV extends JsonObject` across core, cli-types, cli-utils, recipes, `.lumpcode/`; cli-utils `<Preset>PresetOptions` added, `*PresetStepVariables` / `PresetSessionStepVariables` deleted |
| `docs` | 24 | `module-type`, `result-variables` | Docs below |

## Testing strategy

| Level | Covers |
| --- | --- |
| Unit | Layering precedence: call over session over lump level, per top-level `options` key (CLI util and core runtime); each preset builds the same descriptor as today from the new input |
| Integration | A workflow with a custom `.lumpcode/commands/<name>.ts` module receives a typed `options` and a `sessionId` on every call |
| Type test | `options` is typed by the module in `AgentCommandModule<Options>`; `agent.session(module).prompt(text, { options })` rejects a key the module does not declare; `WorkflowResult<RV>` types `variables` |
| E2E | Existing workflow E2E pass unchanged |

## Docs updates

| Document | Change |
| --- | --- |
| `DOCS/author/agents.md` | Custom command module in the new shape; per-call settings are `model`, `extraArgs`, `options` (no `permissions`); the preset permission tables describe `options.permissions` per call and `agentPermissions` in `lumpVariables` until `agent-config` |
| `DOCS/author/workflows.md` | Session and call options: `model`, `extraArgs`, `options`, `timeoutMillis`, `label` (canonical section; `agents.md` links to it) |
| `DOCS/config/types.md`, `config/lump.md`, `reference/packages.md`, cli-types / cli-utils / core READMEs | No `StepVariables` / `*PresetStepVariables`; `<Preset>PresetOptions`, `RV` |
| `DOCS/reference/migrate-0-12.md` | Sections: a custom command module moved to `AgentCommandModule`; `permissions` per call became `options.permissions`; `StepVariables` type arguments removed (`SV` → result variables type) |

## Acceptance criteria

1. No `CommandFn`, `CommandModule`, `StepVariables`, `AgentPermissions`, `stepVariables`, `resolvePresetChatSession` or `PromptOptions.permissions` in the published packages.
2. Every preset reads `model`, `extraArgs` and `options` from its input only.
3. A call without a session id cannot reach a module (type and runtime).
4. Per-call options override session and lump-level values per top-level key (test).
5. `npm run check-types`, package tests and `npm run test:e2e:ci` pass.
