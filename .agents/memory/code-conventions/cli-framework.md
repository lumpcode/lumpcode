# CLI framework

Commander wiring, logging, `--json` envelopes, and the lump config types the CLI exposes.

- Global options (`--json`, `--verbose`) on root program; subcommands read via `command.parent.opts()`; `lump-status` uses `--silent` for summary-only output
- `cliLog`: result envelope only; `--json` → one compact JSON line per invocation. Do not also `note()`/`console.log` a line returned on the command result — `cliLog` reprints the envelope and the line appears twice
- `addCommand`: injectable `exit(1)` on handler `Failure` and Zod parse failure
- Logger: `error` always prints (even with `--json`); `--json` suppresses other operational lines; CLI `--verbose` OR-merges lump-config `verbose`; `createCliLogger` prefixes `[lumpcode]`
- Shell escaping: `shellSingleQuote` from `@lumpcode/core` for user-controlled values; `shellBestEffort` for best-effort fragments
- Lump config has **no** raw `setupWorkspaceFn` / `teardownWorkspaceFn` knobs — CLI generates those from `local.json` + per-lump `baseBranch`. Optional `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` run before generated teardown in the branch workspace; `lump-plan` skips them; not under `gitCommonDirLock` (do not put git mutations there). Preparation is `once` in the workflow, not a hook
- `LumpJsConfig<V, RV, CV, C>`: `V` lump variables, `RV` the workflow result's `variables`, `CV` context variables, `C` the agent command; `defineConfig` infers `V` from `lumpVariables`, `CV` from `contexts` (written before `workflow`) and `C` from `agent.command`, so the workflow is typed without annotation; explicit type args still work and defaults keep untyped configs working
