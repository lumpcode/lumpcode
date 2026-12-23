# CLI conventions

- **Onboarding**: `setup` is the interactive newcomer path (no-op when `local.json` and a lump already exist; `project-setup` is flag-only). First TS stub defaults to `*.ts` (never `*.js`, avoiding `node_modules`/build artifacts). `npx skills add lumpcode/skills` runs non-interactively.
- **Flags & args**: positional args before options; camelCase long options (`--lumpName`, `--contextName`, `--lines`); omit boolean defaults and pass once for non-default (never `--flag true|false`).
- **Lump configs**: omit CLI-default fields (`numberOfContextsPerBranch: 1`, `verbose: false`, `keepHistory: false`); `agent.command` is a preset tag or imported `AgentCommandModule` (flags belong in `command` or `agent.extraArgs`).
- **Scope boundaries**: hidden `login`/`logout` and `LUMPCODE_INTERNAL_ENTRY` processes (`supervisor`, `orchestrator`, `executor`, `branch-discovery`, `session-deletion`) are never user-facing commands. `~/.lumpcode` is reserved for Lumpcode globals (never VM/deploy secrets). Opening PRs stays in `@lumpcode/recipes` (`openPr`, called from `finish`), never in the CLI.
