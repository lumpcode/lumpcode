# Commands, presets, and TS transpile

Agent command modules, presets, session hooks, TypeScript loading, and settings layering.

### Command modules & presets
- **Exports**: `.lumpcode/commands/<name>.{ts,js}` modules must use **named exports** (`command`, optional `createSession` / `sessionExists` / `deleteSession` / `presentOutput`) typed via `defineCommand<Options>` (`defineCommandModule<Options>` for inline modules). `rejectCommandLifecycleExports` (`packages/apps/cli/src/utils/rejectCommandLifecycleExports/main.ts`) rejects `setup` or `teardown` exports at every boundary.
- **Lookup order**: project `.lumpcode/commands/` → global `~/.lumpcode/commands/` (`.ts` before `.js` at each tier) → shipped presets (`presets/<name>.js` only, plain ESM using Node builtins + `./utils/`, no `@lumpcode/core`). Explicit paths only (no implicit `~/.lumpcode` fallback).
- **Installed presets**: copied per CLI version to `~/.lumpcode/commands/presets/<cliVersion>/` (`resolveInstalledPresetsDir`). `ensurePresetCommandsInstalled` copies missing files only (no hash check), so dev preset edits without a version bump require `lumpcode reset-presets`; pre-load `getCommandPath` callers (like `setup`) must call `ensurePresetCommandsInstalled` first.
- **Removed preset**: `cursor` was removed in 0.12.0 (`REMOVED_PRESETS` in `getCommandPath/main.ts`), failing unless a custom `commands/cursor.*` exists. Coded default agent is `claude-code`.

### Shipped preset quirks
- **Common**: headless (`-p`), `.trim()` prompt (nullish/blank skips process), sessions from `createSession`. Copilot, Claude Code, and Antigravity deny agent `git commit` / `git push`; Grok, OpenCode, Codex, and DeepSeek Harness do not by default.
- **`model` flag**: defaults to `auto` for `copilot` only; `claude-code`, `grok`, `opencode`, `codex`, and `antigravity` omit `--model` when unset (Claude Code, Codex, and Antigravity reject `auto`); `deepseek-harness` ignores `model` (`dsh headless` has no `--model` flag; profile owns it).
- **Bootstrap & resume gotchas**:
  - `claude-code` / `grok`: UUID picked by Lumpcode; `--session-id` fails on reuse so `--resume` is passed once `sessionExists` is true.
  - `codex` / `opencode` / `antigravity`: session bootstrap must run in `workspacePath` using `execFileIgnoreStdin` (default piped stdin hangs Codex). Codex parent `exec` options (`--sandbox`, `--add-dir`, `--model`, `extraArgs`) must precede `resume`.
  - `opencode`: SQLite-backed, checked via `opencode export <id>` (1.x) then `opencode session export <id>` (2.x).
  - `deepseek-harness` (`dsh`): `createSession` parses `sessionId` from `dsh headless --json`; always passes `--permission-mode` (default `workspace-write`) and `--approval-policy` (default `never`); session storage in `utils/dshSession.js` hashes `realpath(workspace)` under `<DSH_HOME or ~/.dsh>/sessions/`.
  - `antigravity` (`agy`): defaults `--mode accept-edits --sandbox` with `toolPermission: "proceed-in-sandbox"` (opt into `--dangerously-skip-permissions`), denies git commit/push via `--settings`.

### Sessions & lifecycle (`createCliAgent`)
- `packages/apps/cli/src/utils/createCliAgent/main.ts`: `agent.session(obj)` with a `command` function treats `obj` as an `AgentCommandModule`. Named session creation (including `agent.prompt()`'s `'default'`) stores the in-flight promise in `named` before awaiting so concurrent first calls share one session; rejections clear only the matching entry.
- `sessionExists` / `deleteSession` (`DOCS/author/agents.md#sessions-per-preset`): absent `sessionExists` means `'context'` sessions are replaced rather than resumed; absent `deleteSession` drops the record with one warning.
- Out-of-scope deletion (`utils/deleteSessionData`): `loadable: false` modules return `undefined`; dedicated mode reads project commands from a discovery slot at `origin/<record.discoveryBranch>` (grouped per branch, one child per branch because Node caches ESM by URL); slot failure still deletes global/preset sessions.
- Use **resumable** (not "idempotent") for run behavior.

### Settings layering & TS transpilation
- `resolveAgentCallSettings` (`packages/apps/cli/src/utils/resolveAgentCallSettings/main.ts`) layers `lump → session → call`: `model` and `extraArgs` replace (`[]` clears; validated `string[]`), `options` merges per top-level key. Preset option types live in `packages/apps/cli/src/types/PresetOptions.ts`.
- `applyLumpConfigDefaults` (`packages/apps/cli/src/utils/applyLumpConfigDefaults/main.ts`) fills `agent.command` (lump > local > project) without mutating or emitting empty `agent: {}`. Repo templates with default `options` must merge `options` per top-level key and gate agent-specific defaults on matching `command`.
- Eager load checks: string `agent.command` tags load at config load (`jsConfigToRunLumpInput`); inline modules run `rejectCommandLifecycleExports`. Other `agent.session(tag)` targets load lazily on first use.
- **TS transpile**: `needsTypeScriptTranspile` triggers on `.ts` files or `.js`/`.mjs` files whose relative imports reach `.ts`. `transpileTypeScriptToCachedMjs` bundles via esbuild (`packages: 'external'`, `authoringPackagesPlugin`, each bundled file's `import.meta.url` rewritten to its own source URL, `.gitignore`) into `.lumpcode/.cache/transpile/`. Plain `.js`/`.mjs`/`.cjs` use native `import()`.
- `resolveImportable`: uses native `import()` in Vitest, `dynamicImportForBundle` (`pathToFileURL`) in bundle, and appends `missingPackageHint` on missing non-`lumpcode` bare packages.
