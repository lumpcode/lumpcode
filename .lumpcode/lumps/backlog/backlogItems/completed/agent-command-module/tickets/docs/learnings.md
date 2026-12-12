# Learnings

## Expected

`docs` ticket of `agent-command-module` (impl stage): the docs describe the shipped agent adapter. `AgentCommandModule<Options>` with `AgentCommandInput` (required `sessionId`, `model`, `extraArgs`, `options`), per-call `options` instead of `permissions`, `RV` instead of `StepVariables`. `workflows.md` stays the one canonical section for session and call options and their layering, and `agents.md` links to it. `migrate-0-12.md` gets three sections: command module, `options.permissions`, `StepVariables` type arguments. Acceptance: no `CommandFn`, `CommandModule`, `StepVariables`, `stepVariables` or per-call `permissions` outside `migrate-0-11.md` and the migrate-0-12 "before" material, and every example matches the shipped types. `expect.yml` lists 9 files, about 59 lines removed and 112 added.

## Landed

Working tree, no marker commit yet. 9 files, 181 lines added and 64 removed:

- `packages/apps/cli/DOCS/author/agents.md` (+51 / -11): the "`model` and permissions" section now describes `options.permissions` / `options.outputDetail` per call and the `lumpVariables` lump level, and links to `workflows.md#talk-to-the-agent` for layering. The example types the session with `agent.session<ClaudeCodePresetOptions>`. The custom command module section has a typed `defineCommand<MyAgentOptions>` file and an inline `defineCommandModule<Options>` passed to `agent.session(module)`.
- `DOCS/author/workflows.md` (+6 / -3): options are `model`, `extraArgs`, `options`, `timeoutMillis`, `label`, and `options` layers per top-level key. The session example passes `options.permissions`.
- `DOCS/config/types.md` (+46 / -35): `WorkflowFn` / `WorkflowResult` take `RV extends JsonObject`. The page has the generic `PromptOptions` / `SessionOptions` / `AgentSession`, `AgentCommand` = tag | module | function, `AgentCommandFn` + `AgentCommandInput`, the `AgentCommandModule` interface, `<Preset>PresetOptions` and `JsonObject`.
- `DOCS/config/lump.md`, `DOCS/reference/packages.md`, `cli-utils/README.md` (1–2 lines each): new names.
- `DOCS/reference/migrate-0-12.md` (+62 / -1): the three sections, each with before / after code. The Events bullet also says history and `start` events carry `model` / `extraArgs` / `options` instead of `stepVariables`.
- `cli-types/README.md` (+6 / -4): typed `defineCommand<Options>` and `defineConfig<V, RV>`.
- `packages/core/README.md` (+6 / -6): `AgentCommandFn` quick start, `AgentCommandInput` fields, `PromptOptions.options` layering, `WorkflowResult<RV>`, `HistoryEntry` fields.

Validation: every new example was typechecked in a temporary `.lumpcode/helpers/` file against `lumpcode` / `@lumpcode/cli-types` / `@lumpcode/core`, with `@ts-expect-error` on unknown `options` keys, then removed. `npm run check-types` passes.

## Gap

- `agents.md` is +51 against the estimated +25. That comes from the second example (an inline `defineCommandModule` passed to `agent.session`), which shows `Options` inferred from the module. A module file can't export a `defineCommandModule` result because the CLI loads named exports, so a file example alone could not show it. `types.md` is +46 / -35 against +18 / -20 because it shows the full `AgentCommandInput` and `AgentCommandModule` interfaces. `migrate-0-12.md` is +62 against +45 because of the before / after code blocks.
- `migrate-0-12.md` also names `CommandFn` / `CommandModule` / `stepVariables` in its explanation and tables, not only in "before" code. That is migration material, which is where acceptance criterion 1 allows those names. `ValidationCommandFn` (a removed steps type, from before this ticket) still matches a naive `CommandFn` grep, and so do the new `AgentCommandFn` names.

## Adjustments

- I kept `contextRunState["<commandName>Setup"]` in `agents.md`. `createCliAgent` still stores a module's `setup` state there. Only the `command` input lost `contextRunState`.
- The core README quick start drops a `--session-id` flag. The Claude preset uses `--session-id` only on the first call and `--resume` after that, so passing it on every call would be wrong.
