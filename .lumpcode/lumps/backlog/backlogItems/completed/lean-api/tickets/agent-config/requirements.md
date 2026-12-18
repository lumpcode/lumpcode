# Requirements: The `agent` field

| Field | Value |
| --- | --- |
| **Backlog** | `agent-config` · priority **29** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `contexts-migrate` |
| **Packages** | `@lumpcode/cli` (config load, layers, `createCliAgent`, `lump-plan`, scaffolds), `cli-types` (`LumpAgentConfig`, preset option types), `cli-utils` (preset type exports), this repo's template and lumps, the website install prompt's template. `@lumpcode/core` and `@lumpcode/recipes` unchanged |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

The agent is chosen by a top-level `command`, which also accepts a file path. Its settings sit untyped in `lumpVariables` (`model`, `extraArgs`, `agentPermissions`, `outputDetail`), read by `resolveAgentCallSettings` as the lump level, and typed only by the `cli-utils` `*PresetLumpVariables` types. A typo in a preset permission shows up at run time, if ever.

## Goals

Implement parent decision [6](../../requirements.md#key-decisions) (except the last sentence) and the agent half of decision 7:

1. **The field.** `LumpJsConfig.agent?: LumpAgentConfig` = `{ command?, model?: string, extraArgs?: string[], options? }` (new, `packages/apps/cli/src/types/LumpAgentConfig.ts`, exported by `cli-types` and the `lumpcode` root). `command` is a tag (preset or `.lumpcode/commands/<name>`) or an imported `AgentCommandModule<O>`.
2. **Typed `options`.** In `defineConfig`, `agent.options` is `Partial<O>` for an imported module, `<Preset>PresetOptions` for a built-in tag, `JsonObject` for any other tag or no `command`. The tag map `PresetOptionsByTag` and the `<Preset>AgentPermissions` / `<Preset>PresetOptions` types move to `packages/apps/cli/src/types/PresetOptions.ts` (exported by `cli-types`); `cli-utils` re-exports them under the same names.
3. **One lump-level reader.** `resolveAgentCallSettings` (canonical owner of call over session over lump) takes `lump?: AgentCallSettingsLayer` (the lump's `agent` minus `command`) instead of `lumpVariables`. `createCliAgent` takes `agent?: LumpAgentConfig` instead of `defaultCommand`: `agent.command` is the default command, the rest is the lump layer for prompts and for `createSession`'s `model`.
4. **Layers.** `applyLumpConfigDefaults` (owner): when the lump leaves `agent.command` out, local then project `command` fills it in (lump > local > project), keeping the lump's `model`, `extraArgs`, `options`. `project.json` / `local.json` keep their `command` key.
5. **Load checks** in `validateLumpJsConfigFields`, after the removed-field check, one line each:
   - `REMOVED_IN_0_12` gains `{ field: 'command', replacement: 'agent: { command }' }`.
   - A string `agent.command` that is a file ref (`isCommandFileRef`): `AGENT_COMMAND_FILE_PATH` = `agent.command takes a preset tag or an imported command module, not a file path: import the module in config.ts and pass it, for example: import * as myAgent from './agents/my-agent.ts'`. `agent.session('./x.js')` throws it too.
   - Any other bad shape, `invalidAgentMessage(key)`: `agent must be { command, model, extraArgs, options }: <key> is invalid` (`command` not a non-empty string or a module object with a `command` function, a bare function included; `model` not a string; `extraArgs` not a string array; `options` not a plain object).
6. **`lumpVariables` is the author's data** (decision 7): nothing reads the four preset keys there, and they are never checked (decision 15).
7. **`lump-plan` shows the resolved agent.** `PlanLumpOutput.agent?: { command?: string; module?: true; model?; extraArgs?; options? }`, after the layers of goal 4, absent when no layer sets anything. Text output: one line after `disabled`, `agent: <tag | imported module>`, plus ` (model <m>)` when set. Dedicated mode returns the same through the discovery child's JSON.
8. **Migrations.** `.lumpcode/templates/main.ts` merges `agent: { ...TEMPLATE_AGENT, ...config.agent }`, the template's model, effort `extraArgs` and `options.permissions` applying only when the resulting command is `claude-code`, and passes `config.lumpVariables` through untouched (no cast, no injected keys). The repo lumps setting `lumpVariables.model` move it to `agent.model`. The `setup` and `lump-create` stubs, the E2E harness and inline E2E configs write `agent: { command }`. The project / local schema `command` descriptions say it fills in the lump's `agent.command`. The website install prompt's template (`packages/apps/website/app/assets/install-prompt.md`) gets the same minimal move to `agent: { command }`, so `installPromptDryRun.unit.test.ts` stays green; `docs` polishes its prose later.

## What it removes

- `LumpJsConfig.command`, `OutputDetailVariables`, `lumpLevel()` in `resolveAgentCallSettings`, the file-ref branches of `loadWorkflowCommandModule` and `loadCommandModule`.
- `ClaudeCodePresetLumpVariables`, `CodexPresetLumpVariables`, `CopilotPresetLumpVariables`, `CursorPresetLumpVariables`, `GrokPresetLumpVariables`, `OpenCodePresetLumpVariables`, `PresetExtraArgsVariables`, and their `cli-utils` exports.

## Non-goals

- Typing the options of the default `agent.prompt()` from the lump's `agent`: ticket `agent-prompt-options`.
- Renaming `command` in `project.json` / `local.json`; a project-level `model`.
- Module `setup` (deleted by `remove-lifecycle-hooks`); DOCS, website, READMEs (`docs`).

## Testing strategy

Tests first (`expect-test.yml`). Unit: layering in `resolveAgentCallSettings` and `createCliAgent`, `applyLumpConfigDefaults` filling `agent.command`, the load messages. Guard: `lumpVariables { model, extraArgs, agentPermissions, outputDetail }` reach no call setting and no `createSession`. Integration on temporary config folders: a preset tag and an imported module as `agent.command`, typed `options` reaching the module, a file-ref `agent.command` failing. `lump-plan` text and `--json` on a real lump folder. Type tests for goal 2. Existing tests that set the lump's `command` or the preset keys move to `agent`.

## Acceptance criteria

- `agent: { command: 'claude-code', options: { permissions: { permissionMode: 'bogus' } } }` in `defineConfig` is a type error; `'bypassPermissions'` type-checks and reaches the preset.
- A lump with `command: 'cursor'` fails the load with the removed-fields line naming `command (agent: { command })`.
- A lump with `lumpVariables: { model: 'x' }` and no `agent` loads, and no agent call or session gets model `x`.
- `project.json` `command: 'cursor'` and a lump `agent: { model: 'm' }` run `cursor` with model `m`; `lump-plan --json` shows `agent: { command: 'cursor', model: 'm' }`.
- `agent: { command: './agents/x.js' }` fails with `AGENT_COMMAND_FILE_PATH`.
- `grep` finds no read of `lumpVariables.model`, `.extraArgs`, `.agentPermissions` or `.outputDetail` outside tests and the backlog.
- `npm run check-types` (`.lumpcode` included), the package tests and `npm run test:e2e:ci` pass.
