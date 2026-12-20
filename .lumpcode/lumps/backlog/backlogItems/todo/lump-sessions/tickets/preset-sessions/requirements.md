# Requirements: Preset sessions

| Field | Value |
| --- | --- |
| **Backlog** | `preset-sessions` · priority **29** · ticket 2 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `named-sessions` |
| **Packages** | `@lumpcode/cli` (preset files under `src/presets/commands/`) only |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D7, D13, D15) and [`../../types.md`](../../types.md) (`SessionRefInput`, `AgentCommandModule`) stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

After `named-sessions`, only `claude-code` can say a session exists and delete it. Every other preset gives `resumed: false` and leaves its sessions on disk with a warning.

## Goals

1. **`sessionExists` and `deleteSession`** in `cursor`, `codex`, `copilot`, `opencode` and `grok`, each from the agent's own storage or CLI. Start from the table in `../../../../keep/global-agent-sessions/memo.md` ("Preset | Session id | Name support | Delete") and check each row against the agent's current CLI (`--help`, its docs, its files on a real install when available):
   - `cursor`: the chat folder under the Cursor config dir (`resolveCursorConfigDir`) for the workspace's hash.
   - `copilot`: the folder under `~/.copilot/session-state/`.
   - `codex`: `codex delete <id>`; existence from its session files, or its CLI if that is the only reliable way.
   - `opencode`: `opencode session delete <id>`; existence from `opencode session list` or its storage.
   - `grok`: both only if Grok Build has a reliable way; else neither export and a comment saying why.
2. **Shared rules** for every export: storage paths honor the agent's own config-dir env var when it has one; a CLI call uses `execFileIgnoreStdin` with a 30-second timeout; an unknown id resolves (`deleteSession`) or gives `false` (`sessionExists`); any other failure throws (the caller logs it, D13). `sessionExists` must be reliable: a session that does not exist never returns `true`.
3. **Preset files stay shipped files** (`// PRESET COMMAND : DO NOT MODIFY THIS FILE`): the new exports reach installed presets through the preset version sync; helpers go in `presets/commands/utils/`.
4. **Resume after a recreated worktree** (D7): for each preset, create a session in a worktree, remove the worktree, recreate it at the same path, and check `sessionExists` and a resumed prompt. Write the result in `resume-results.md` in this folder: one row per preset, columns `Preset | sessionExists | deleteSession | Resumes after recreate | How verified` (a real run, or the agent's documented storage when the agent is not installed on the machine, said so). The `docs` ticket copies it.

## Non-goals

Changing how presets create sessions or run prompts; `claude-code` (done).

## Testing strategy

Per preset: file-based ones with storage in `os.tmpdir()` through the config-dir env var or an injected home; CLI-based ones with a fake executable first on `PATH` that records its arguments. Cases: exists, delete, exists false after delete, unknown id, a failing CLI throws.

## Acceptance criteria

- Each of the five presets exports both functions, or (grok only) neither with a comment.
- The tests above pass without any agent installed.
- `resume-results.md` has one row per built-in preset, `claude-code` included.
