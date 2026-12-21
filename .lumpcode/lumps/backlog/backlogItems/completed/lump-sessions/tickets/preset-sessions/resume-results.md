# Resume results: built-in presets

Checked 2026-12-21. Only `claude` was installed with a sign-in; `codex` 0.179.0, `opencode` 1.19.6 and `copilot` 1.0.129 were installed without one (CLI help and real delete / export calls on fabricated sessions, no prompt); `grok` and `agy` were not installed.

Checked again 2026-12-21 on a machine with every CLI installed, with real prompts through the preset modules: prompt in a worktree, worktree removed and re-added at the same path, `sessionExists`, second prompt, `deleteSession`. This found two bugs, fixed afterwards: `codex` and `opencode` created their session in the folder the CLI runs from, and both agents keep that folder on resume, so they worked in the project root instead of the worktree; and OpenCode 2.x moved `opencode export` to `opencode session export`.

| Preset | Version | Resumes after recreate |
| --- | --- | --- |
| `codex` | 0.179.0 | Yes, and works in the worktree once created there |
| `copilot` | 1.0.129 | Yes |
| `grok` | 2.0.25 | Yes |
| `opencode` | 2.6.6 | Not run (provider signed out). The session is found and deleted from any folder, and keeps the folder it was created in |
| `antigravity` | 1.6.1 | Not confirmed (API refused the location). The conversation is still listed after the recreate, and `clean` removes it |

First check:

| Preset | sessionExists | deleteSession | Resumes after recreate | How verified |
| --- | --- | --- | --- | --- |
| `claude-code` | `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<any folder>/<id>.jsonl` | removes that file and its `<id>/` folder | Yes | Real run: prompt in a worktree, worktree removed and re-added at the same path, `sessionExists` true, `claude --resume` recalled the first prompt; `deleteSession` then gave `false` |
| `codex` | a `rollout-*-<id>.jsonl[.zst]` under `<CODEX_HOME or ~/.codex>/sessions/` | `codex delete --force <id>` (without `--force` it refuses outside a terminal); nothing found under `sessions/` or `archived_sessions/` resolves | Expected (resume is by thread id, not by cwd); not run | CLI 0.179.0 without sign-in: `codex delete --force` removed a fabricated rollout file; an unknown id exits 1 with "No active or archived session found" |
| `copilot` | the folder `<COPILOT_HOME or ~/.copilot>/session-state/<id>/` | removes that folder (the `session-store.db` search index keeps a stale row) | Expected (`--session-id` is a global id); not run | `copilot help config` (1.0.129) documents `session-state/<session-id>/`; `copilot help environment` documents `COPILOT_HOME` |
| `opencode` | `opencode export <id>` exits 0 | `opencode session delete <id>`; "Session not found" resolves | Expected (sessions live in one SQLite db, found by id from any folder; the project id of a git worktree comes from its root commit); not run | CLI 1.19.6 without sign-in: a session row inserted in `opencode.db` was exported from another folder and deleted from `/`; an unknown id fails with "Session not found" |
| `grok` | `<GROK_HOME or ~/.grok>/agent-host/sessions/<id>` or `sessions/<any folder>/<id>` | removes both places | Expected (every cwd folder is searched); not run | Not installed: the storage `grokSessionExists` already reads (verified with `grok` 2.0.21 in `remove-cursor-preset`) |
| `antigravity` | `agy conversations list --limit 0` shows the id in its first column (run in the workspace when it exists) | `agy conversations clean --yes <id>`, only for an id the list shows; throws (data left, logged) when the workspace is gone and the id is not listed, or when the id is still listed after `clean` (open in another process) | Unknown: agy scopes conversations to the folder it starts in, so the same path should find it; not run | Not installed: [Managing conversations](https://antigravity.google/docs/cli/conversations.md) documents `list` (full ids, read-only) and `clean --yes <id>`; no storage path is documented |
