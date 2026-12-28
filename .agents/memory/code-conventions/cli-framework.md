# CLI framework

Commander wiring, logging, envelopes, hooks, and `defineConfig` typing (`packages/apps/cli/src/`).

- **Commander & validation (`utils/addCommand`)**: root holds `--json` / `--verbose` (`lump-status` adds `--silent`). Options starting with `Removed:` (`REMOVED_OPTION_PREFIX`) are hidden via `.hideHelp()` yet remain parseable for tests; `removedCliNameMessage` (`utils/removedCliNames`) intercepts removed commands/options in `main.ts` before Commander. Share option validation (`Success | Failure`) between `superRefine` and handlers since unit tests call handlers directly.
- **Output & logging**: `cliLog` prints the result envelope (`--json` = one JSON line); never `note()`/`console.log()` lines already returned on `result.messages`. `createCliLogger` prefixes `[lumpcode]`, always prints `error`, suppresses non-error stdout under `--json`, and sends operational warnings (`workerNotRunningWarning`, `legacyDaemonConfigWarning`) to stderr in `--json`/follow modes.
- **Shell quoting**: use `shellSingleQuote` (`@lumpcode/core`) for user-controlled values and `shellBestEffort` for best-effort cleanup commands.
- **Workspace hooks**: lump config has none (no raw `setupWorkspaceFn` / `teardownWorkspaceFn`, no `postSetupWorkspace*` / `postTeardownWorkspace*`, all in `REMOVED_IN_0_12` where applicable). Per-branch work goes in `prepare` / `finish`, long-lived listeners in `followup`; `jsConfigToRunLumpInput` passes `makeLumpWorkspaceFns` output straight to core.
- **`defineConfig<V, RV, CV, L, C>` typing**: the one implementation is `packages/apps/cli/cli-types/src/helpers/defineConfig.ts` (re-exported by `cli-utils` and `lumpcode`); CLI tests import it from `@lumpcode/cli-types`. Preserve the type-inference invariants documented in JSDoc across:
  - `defineConfig` (`L extends V | undefined = V | undefined`, no `NoInfer`, so one-spread reuse works)
  - `ContextsKitFn` (`packages/apps/cli/src/types/ContextsKitFn.ts`, `{ readonly kit?: true }` tag for `CV` inference)
  - `AgentOptionsOf<C>` (`packages/apps/cli/src/types/AgentOptionsOf.ts`) + `Agent` overloads (`packages/core/src/types/Agent.ts`) + `AO` last on `WorkflowFn` (`packages/core/src/types/Workflow.ts`)
  - template wrappers preserving `C extends LumpAgentCommand = typeof COMMAND` (`.lumpcode/templates/main.ts`).
