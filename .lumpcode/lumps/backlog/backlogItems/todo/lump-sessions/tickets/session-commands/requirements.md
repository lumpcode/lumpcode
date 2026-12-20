# Requirements: Session commands

| Field | Value |
| --- | --- |
| **Backlog** | `session-commands` · priority **29** · ticket 4 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `named-sessions` |
| **Packages** | `@lumpcode/cli` (two commands) |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D17) and [`../../types.md`](../../types.md) ("CLI: commands") stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

An operator cannot see which sessions a worker holds, nor delete one a lump no longer uses (a context removed from `contexts`, a `push: false` context that never runs again).

## Goals

1. **`lumpcode session-list [--lump <lump>] [--context <context>] [--json]`** on the current project (`projectName` from `project.json`, like `worker-log`):
   - Table columns: `LUMP`, `CONTEXT`, `NAME` (`—` when anonymous), `COMMAND`, `KEPT` (`no` or `<maxIdleDays>d`), `OWNER` (`live` / `dead`; `—` for kept records, whose owner does not matter), `LAST USE` (local time, `YYYY-MM-DD HH:mm`), `IDLE` (whole days). Sorted by lump, context, name.
   - `--json`: an array of `SessionRecord` plus `ownerLive: boolean` and `idleDays: number`.
   - No match: `No sessions.` (table) or `[]` (JSON).
2. **`lumpcode session-delete --lump <lump> [--context <context>] [--name <name>]`**: takes every record matching the filters (all given filters must match), deletes their data through `deleteSessionData`, prints `Deleted <n> session(s):` and one line per session (`<lump> / <context> / <name or anonymous> (<command> <sessionId>)`), or `No session matches.`; exit 0 either way. Missing `--lump`: Commander's required-option error, exit 1. A session in use by a live workflow is deleted anyway (the operator asked); its next prompt is the agent's error.
3. **Structure**: `commands/session-list/` and `commands/session-delete/` with the usual `Input` / `Output` / `Injections` exports, registered in `commands/index.ts` and `main.ts` with `projectRoot`, `localConfigFolderPath`, `globalConfigFolderPath`. Shared logic stays in `utils/sessionRegistry` (no import of another command's `main`).

## Non-goals

`--all`, `--expired`, `session show`, `session resume` (`keep/global-agent-sessions`); the docs (`docs` ticket).

## Testing strategy

Unit tests with a fake global folder in `os.tmpdir()` and a fake command module: filters, table and JSON output, anonymous names, live and dead owners, empty registry, delete by lump / lump and context / full key, `deleteSession` called, no match exits 0.

## Acceptance criteria

- `session-list` prints the columns above and `--json` the records with `ownerLive` and `idleDays`.
- `session-delete` deletes only matches, record and data, and prints them.
- Neither command imports another command's `main`.
