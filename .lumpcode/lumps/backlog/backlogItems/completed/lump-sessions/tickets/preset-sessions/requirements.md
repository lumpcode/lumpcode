# Requirements: Preset sessions

| Field | Value |
| --- | --- |
| **Backlog** | `preset-sessions` · priority **29** · ticket 2 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `named-sessions` |
| **Packages** | `@lumpcode/cli` (preset files under `src/presets/commands/`) only |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D5, D14, D16) and [`../../types.md`](../../types.md) (`SessionRefInput`, `AgentCommandModule`) stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

After `named-sessions`, only `claude-code` can say a session exists and delete it. Every other preset gives `resumed: false` and leaves its sessions on disk with a warning.

## Goals

1. **The exports per preset**, each from the agent's own storage or CLI, checked against the agent's current CLI (`--help`, its docs, its files on a real install when available). The table in `../../../../keep/global-agent-sessions/memo.md` is a starting point, written before `cursor` became `grok` and before `antigravity`:
   - `codex`: `deleteSession` with `codex delete <id>`; `sessionExists` from its session files, or its CLI if that is the only reliable way.
   - `copilot`: the folder under `~/.copilot/session-state/` (or its config-dir env var).
   - `opencode`: `opencode session delete <id>`; existence from `opencode session list` or its storage.
   - `grok`: `sessionExists` wraps the existing helper, `({ sessionId }) => grokSessionExists(sessionId)` (it takes a positional id); `deleteSession` removes `<home>/agent-host/sessions/<id>` and `<home>/sessions/<any folder>/<id>` (home: `GROK_HOME` or `~/.grok`), like the check finds them.
   - `antigravity` (`agy`): both, from its conversation storage or CLI. If `agy` has no reliable way for one of them, leave that export out and say why in a comment (`resumed: false`, or data left and logged).
2. **Shared rules** for `sessionExists` and `deleteSession`: storage locations come from the agent's own env vars, never from prompt options; the agent CLI calls they make (never prompts, which keep the workflow timeout) use `execFileIgnoreStdin` with a 30-second timeout; an unknown id resolves (`deleteSession`) or gives `false` (`sessionExists`); any other failure throws (the caller logs it, D14). `sessionExists` must be reliable: a session that does not exist never gives `true`.
3. **Preset files stay shipped files** (`// PRESET COMMAND : DO NOT MODIFY THIS FILE`): the new exports reach installed presets through the preset version sync; helpers go in `presets/commands/utils/`.
4. **Resume after a recreated worktree** (D5): for each preset, create a session in a worktree, remove the worktree, recreate it at the same path, and check `sessionExists` and a resumed prompt. Write `resume-results.md` in this folder: one row per built-in preset (`claude-code` included), columns `Preset | sessionExists | deleteSession | Resumes after recreate | How verified` (a real run, or the agent's documented storage when the agent is not installed, said so). The `docs` ticket copies it.

## Non-goals

Changing how presets create sessions or run prompts; `claude-code` (done).

## Testing strategy

Per preset: file-based storage in `os.tmpdir()` through the agent's env var or an injected home; CLI-based ones with a fake executable first on `PATH` that records its arguments. Cases: exists, delete, exists false after delete, unknown id, a failing CLI throws. Call the exports of the imported preset module with `{ sessionId, workspacePath }`, as the loader does, not the helpers directly.

## Acceptance criteria

- `codex`, `copilot`, `opencode` and `grok` export both functions; `antigravity` exports both, or leaves one out with a comment saying why.
- The tests above pass without any agent installed.
- `resume-results.md` has one row per built-in preset.
