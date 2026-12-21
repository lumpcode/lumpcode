# Requirements: Session commands

| Field | Value |
| --- | --- |
| **Backlog** | `session-commands` · priority **30** · ticket 4 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `session-sweep` (`deleteSessionData`, `loadSessionCommandModule`) |
| **Packages** | `@lumpcode/cli` (two commands) |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D13, D14, D18) and [`../../types.md`](../../types.md) ("CLI: commands") stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

An operator cannot see which sessions a worker holds, nor delete one a lump no longer uses (a context removed from `contexts`, a `push: false` context that never runs again).

## Goals

1. **`lumpcode session-list [--lump <lump>] [--context <context>] [--json]`** on the current project (`projectName` from `project.json`, like `worker-log`):
   - Table columns: `LUMP`, `CONTEXT`, `NAME` (`—` when anonymous), `COMMAND`, `SESSION ID` (full), `LIFESPAN` (`ephemeral` or `context <maxIdleDays>d`), `OWNER` (`live` / `dead`), `LAST USE` (local time, `YYYY-MM-DD HH:mm`), `IDLE` (whole days). Sorted by lump, context, name.
   - `--json`: an array of `SessionRecord` (with `cwd`) plus `ownerLive: boolean` and `idleDays: number`. The id and `cwd` are what an operator needs to resume or fork a session by hand in the agent.
   - No match: `No sessions.` (table) or `[]` (JSON).
2. **`lumpcode session-delete --lump <lump> [--context <context>] [--name <name>]`**: takes every record matching all the given filters, then deletes their data inline with `deleteSessionData` and `loadSessionCommandModule` (the same rules as the deletion child), and prints `Deleted <n> session(s):` and one line per session (`<lump> / <context> / <name or anonymous> (<command> <sessionId>)`), or `No session matches.`; exit 0 either way. Missing `--lump`: Commander's required-option error, exit 1. A session held by a live process is deleted anyway (the operator asked); that process records it again on its next prompt (D6), with the agent's conversation started over.
3. **Structure**: `commands/session-list/` and `commands/session-delete/` with the usual `Input` / `Output` / `Injections` exports, registered in `commands/index.ts` and `main.ts` with `projectRoot`, `localConfigFolderPath`, `globalConfigFolderPath`. Shared logic stays in utils (no import of another command's `main`).

## Non-goals

`--all`, `--expired`, `session show`, `session resume` (`keep/global-agent-sessions`); the docs (`docs` ticket).

## Testing strategy

Unit tests with a fake global folder in `os.tmpdir()` and a fake command module: filters, table and JSON output, anonymous names, both lifespans, live and dead owners, empty registry, delete by lump / lump and context / full key, `deleteSession` called, no match exits 0.

## Acceptance criteria

- `session-list` prints the columns above and `--json` the records with `ownerLive` and `idleDays`.
- `session-delete` deletes only matches, record and data, and prints them.
- Neither command imports another command's `main`.
