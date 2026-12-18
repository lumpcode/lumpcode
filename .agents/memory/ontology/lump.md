# Lump

One campaign: a folder `.lumpcode/lumps/<lumpName>/` whose config says how to find contexts, what workflow runs on each, and which agent. Large work too big for one chat, both repetitive edits and planned feature roadmaps. Type: `LumpJsConfig` in `packages/apps/cli/src/types/`. Core input after CLI adaptation: `RunLumpInput` (`packages/core/src/usages/runLump/`).

A lump needs exactly one context source and one `workflow` (`WorkflowFn` in `packages/core/src/types/Workflow.ts`), called once per context. Its `WorkflowResult` decides the outcome: `push: false`, a throw or an abort skips the commit. `contextRunState` (`packages/core/src/types/ContextRunState.ts`) is one mutable object per context run, shared by `setupFn`, command modules and `teardownFn`. Execution order and failures: `domain/engine-lifecycle.md`. A lump may come from a recipe factory (see `recipe.md`).

Removed in 0.12.0: `steps`, `prompt` and `registerCommands` are ignored with a warning (`validateLumpJsConfigFields`), a lump without `workflow` is invalid, and a folder with only `config.json` fails to load.

- Lump config precedence: **`config.ts` > `config.js`** (a `config.json` beside them is ignored); hook `*Fn` paths and custom commands support **`.ts`**; shipped presets stay **`.js`** only; `lump-create --config` scaffolds `ts` (default) or `js`
- Per-lump `disabled`: boolean or zero-arg sync/async fn (a string fails the load since 0.12.0) — phase 1 returns `{ skipped: true, reason: 'disabled' }` (exit 0 on manual `run`); daemon `runTick` logs info and continues; no `enable`/`disable` subcommands
