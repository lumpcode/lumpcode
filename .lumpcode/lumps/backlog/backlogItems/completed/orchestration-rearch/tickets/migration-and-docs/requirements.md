# Requirements: Migration and docs

| Field | Value |
| --- | --- |
| **Backlog** | `migration-and-docs` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `worker-commands`, `planner-followups` |
| **Packages** | `@lumpcode/cli` (`setup`, warnings), `packages/apps/cli/DOCS/`, `packages/apps/website`, `packages/apps/dashboard`, `.agents/skills/lumpcode/`, this repo's `.lumpcode/`, `scripts/hetzner-daemon-vm` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Users have daemons today. They need a clear path to groups, and every doc, schema and example must describe the worker as built.

## Goals

1. **Warning**: when `.lumpcode/daemons/` is non-empty and no group exists, any worker command warns once with the link to that section. Removed commands and options fail naming their replacement, `start --foreground` included ("`start`, then `worker-log`").
2. **Migration section** "Daemons become groups" in `DOCS/reference/migrate-0-12.md` (0.12.0 is one breaking release), with a prompt an agent can follow to convert daemon configs to groups; it says that `workspaceStrategy` is removed (a warning, ignored), that repos without linked worktrees cannot run a worker, that legacy unlocked worktrees under `.lumpcode/worktrees/` are removed by the worker's first cleanup pass after `start`, and that the main worktree is dedicated on a worker (changes in it are discarded). It also says that a dedicated `lumpcode run` now executes in its own execution worktree, while setup hooks (`setupFn`, `postSetupWorkspace*`) still run in the `run` process, whose current directory is the main worktree: a hook that writes files through relative paths must write them under the workspace path instead, or move that work into the workflow. It says that native Windows is not supported from 0.12.0 and that WSL 2 is, as Linux (the VM kept alive, the repo on the Linux filesystem, the agent installed in WSL), and every page that mentions Windows (for example `reference/troubleshooting.md`) says the same; CI no longer runs on Windows. It says what must move from templates to `project.json` ([5c](../../requirements.md#d5c)): `.env` copies to `envFiles`, dependency installs to `refreshCommand` (`npm install`, not `npm ci`), since slots and execution worktrees start fresh and load the config before any workflow code.
3. **`setup`** adds a `global` group (every lump, every 5 minutes). In dedicated mode, an edit made after "Plan has no contexts" is committed and pushed before the first run, which plans from origin like `lumpcode run`: today that edit is ignored, and a slot move can discard it.
4. **Docs**: commands, config (`envFiles`, groups, removed fields), concepts (worker, groups, pool, LumpExecution), operations; README and `llms.txt`. Follow `.agents/memory/writing/`.
5. **Website**: publish `groupConfig.schema.json`, retire `daemonConfig.schema.json`, update `install-prompt.md`.
6. **Skill** `.agents/skills/lumpcode/SKILL.md` and this repo's `.lumpcode/daemons/main.json` converted to a group; `scripts/hetzner-daemon-vm` updated.
7. **This repo**: `project.json` gets `envFiles` (`.env`, `.env.*`, `**/.env`) and a `refreshCommand` that installs dependencies (`npm install && npm run build && npm cache verify`); `.lumpcode/templates/main.ts` drops `copyEnvFiles` and its `npm ci`. Required, not optional: today's `refreshCommand` fails in a fresh worktree.
8. **0.11 leftovers**: the 0.11 helpers the earlier tickets kept for the 0.11 stop (`stopDaemon`, `supervisorPaths`, `readDaemonMeta`, `readDaemonPidIfAlive`, `resolveDaemonPaths`, `killDaemonLeftovers`) and dead code (`daemonRunTelemetry`, `evaluateTooManyOpenBranchesSkip` in `runLumpFromJsConfig`) are deleted. So are the 0.11 daemon utils whose last callers `worker-commands` removed (`daemonSchedulerFiles`, `startDaemonDesired`, `listRunningProjectDaemons`, `resolveDaemonCommandScope`, `daemonFileBaseName`, `withDaemonContextTelemetry` and the `DaemonRunTelemetry` type), `retainLumpcodeLogs`'s per-daemon log trimming, and the dedicated-mode `makeWorktreeWorkspaceFns` (0.11 `git switch` and `worktree add` in the main worktree): `lump-plan` plans with the execution-worktree setup the worker runs, so it never prints a setup command the worker does not run. Live 0.11 processes are the `supervisor` ticket's (`start` refuses, `stop` stops them).

## Non-goals

- Any behavior change: docs describe what the previous tickets built.

## Testing strategy

A migration E2E: a repo with daemons and no group shows the warning; `setup` writes the global group and `start` fires it; the scaffolded `.lumpcode/.gitignore` has `/discovery/`; a fresh execution worktree of this repo loads and runs its lumps with only `envFiles` and `refreshCommand` (goal 7). Docs link checks as the website build runs them.

## Acceptance criteria

- No doc, schema, skill or example mentions daemons except the migration section.
- The migration prompt converts this repo's daemon config into a group that `start` runs.
- This repo's lumps run on a worker with no template preparation (`copyEnvFiles`, `npm ci` gone).
