# Requirements: Default agent options typed by the lump's `agent`

| Field | Value |
| --- | --- |
| **Backlog** | `agent-prompt-options` · priority **31** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `push-per-context` (the chain before it: `contexts` for `defineConfig` inference, `agent-config` for `agent`, `PresetOptionsByTag` and the command type parameter) |
| **Packages** | `@lumpcode/core` (`Agent`, `WorkflowInput`, `WorkflowFn`: types only), `@lumpcode/cli` types (`AgentOptionsOf`, `LumpJsConfig.workflow`), `cli-types` (export), this repo's template. No runtime change; recipes unchanged |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical (decision 6, last sentence). This file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

After `agent-config`, `agent.options` in `defineConfig` is typed by the lump's `agent.command`, but the workflow's `agent` is still the untyped `Agent`. `agent.prompt('…', { options: { permissions: { permissionMode: 'bogus' } } })` type-checks, and `agent.session()` gives an `AgentSession<JsonObject>`. Only `agent.session(module)` and `agent.session<ClaudeCodePresetOptions>('claude-code')` are typed (`agent-command-module`, which deferred this case).

## Goals

1. **`AgentOptionsOf<C>`**, new in `packages/apps/cli/src/types/AgentOptionsOf.ts`, exported by `cli-types` and the `lumpcode` root. The one mapping from a command type to its options: a module (any object whose `command` is an `AgentCommandFn<O>`, an `import * as` namespace included) gives `O`; a built-in tag gives `PresetOptionsByTag[tag]`; any other tag, and the wide default of `agent-config`'s command type parameter (`C` below), give `JsonObject`. `LumpAgentConfig`'s `options` uses it (`Partial<AgentOptionsOf<C>>`), replacing the conditional `agent-config` wrote there.
2. **Core `Agent<Options extends JsonObject = JsonObject>`.** `Options` types the default command only:
   - `prompt(text, options?: PromptOptions<Options>)`.
   - `session(options?: SessionOptions<Options> & { command?: undefined })` returns `AgentSession<Options>`.
   - Explicit commands keep today's rule: a module or function infers its own `Options`; a tag, as an argument or as `options.command`, gives `JsonObject` unless the author names the type (`session<O>('codex')`). The default command could be another tag at run time only through local or project config, which types cannot see.
3. **`WorkflowInput<V, CV, AO extends JsonObject = JsonObject>`** (`agent: Agent<AO>`) and **`WorkflowFn<V, RV, CV, AO>`**: `AO` is added last, so every existing reference keeps its meaning. `RunLumpInput` and the core runtime keep the default: the runtime agent is `Agent`, and `Agent<X>` stays assignable to `Agent` and back (method parameters), so kit helpers that take `agent: Agent` accept a typed one.
4. **`LumpJsConfig.workflow`** is `WorkflowFn<V, RV, CV, AgentOptionsOf<C>>`. `defineConfig` needs no change: it already infers `C` from `agent.command`. An `agent` literal is not context sensitive, so it types `workflow` whatever its position in the object (unlike an inline `contexts` function, decision 5).
5. **Templates.** A wrapper types its lumps' default agent with the default of its own command parameter. `.lumpcode/templates/main.ts`: `defineLump<V, RV, CV, C extends … = typeof COMMAND>` (`COMMAND` stays a `const`), so a lump that sets no `agent.command` gets `ClaudeCodePresetOptions` in `agent.prompt()`, and one that sets `agent: { command: 'codex' }` gets the codex options. The default must be a literal type: a template whose command is a `string` variable gives `JsonObject` (a TypeScript limit, accepted).

Limits (accepted, no workaround): a lump that sets no `agent.command` in a plain `defineConfig` gets `JsonObject` even when `local.json` or `project.json` fills the command in; a recipe's workflow keeps `Agent` (`JsonObject`).

## Testing strategy

Type tests only (`expectTypeOf`, `@ts-expect-error`); the runtime does not change and its tests must pass untouched. They import from the `lumpcode` root as an author does. `npm run check-types` covers this repo's template and every lump that wraps a recipe in it.

## Acceptance criteria

- In `defineConfig({ agent: { command: 'claude-code' }, workflow: async ({ agent }) => … })`, `agent.prompt('x', { options: { permissions: { permissionMode: 'bogus' } } })` is a type error and `'bypassPermissions'` type-checks, with `agent` written before or after `workflow`. Same for `(await agent.session()).prompt`.
- An imported module `AgentCommandModule<{ tier: 'a' | 'b' }>` as `agent.command` types `agent.prompt`'s `options.tier`.
- No `agent`, a custom tag, or `agent: { model }` alone: `agent.prompt` options are `JsonObject`.
- A wrapper with `C = 'claude-code'` as default types a lump without `agent` as Claude Code, and a lump with `agent: { command: 'codex' }` as codex.
- A workflow passes its typed `agent` to a function taking `Agent`; a recipe's `WorkflowFn` still fits `defineConfig` and the template.
- `npm run check-types` (`.lumpcode` included) and every package's tests pass.
