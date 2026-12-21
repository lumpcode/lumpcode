# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect.yml` asked for `sessionExists` and `deleteSession` in the `codex`, `copilot`, `opencode` and `antigravity` presets, and `deleteSession` in `grok` (its `sessionExists` wraps `grokSessionExists`). Storage comes from the agent's own env vars; CLI calls use `execFileIgnoreStdin` with a 30 s timeout; an unknown id resolves or gives `false`; other failures throw. Helpers go in `presets/commands/utils/` (one file per agent). Tests in `session.unit.test.ts` call the preset module exports with `{ sessionId, workspacePath }`, using a temp home or a fake executable first on `PATH`. `resume-results.md` gives one row per built-in preset. No `testPlan.md`.

## Landed

Working tree, no marker commit yet.

- Presets: `codex.js`, `copilot.js`, `opencode.js`, `grok.js` and `antigravity.js` under `packages/apps/cli/src/presets/commands/`. Each adds one import plus `sessionExists` and `deleteSession`, at +5 lines each.
- New helpers in `utils/`:
  - `codexSession.js` (+41): matches `rollout-*-<id>.jsonl[.zst]` under `$CODEX_HOME/sessions`, then runs `codex delete --force <id>`.
  - `copilotSession.js` (+28): checks or removes `$COPILOT_HOME/session-state/<id>/`.
  - `openCodeSession.js` (+35): runs `opencode export <id>` and `opencode session delete <id>`.
  - `deleteGrokSession.js` (+24).
  - `antigravitySession.js` (+41): runs `agy conversations list --limit 0` and `agy conversations clean --yes <id>`.
- `session.unit.test.ts` (+183/−2):
  - File-based cases for grok and copilot.
  - CLI cases with one fake `codex`/`opencode`/`agy` script that records its arguments: exists, delete, false after delete, unknown id, a failing CLI throws.
- `resume-results.md` (+12): six rows. Only `claude-code` was resumed in a real run after the worktree was recreated.
- `npm run test -w=@lumpcode/cli` (1674 tests) and `npm run check-types` pass.

## Gap

- All five presets export both functions, so `antigravity` needed no omission comment.
- `session.unit.test.ts` is +183 against an estimate of +150, and `resume-results.md` is +12 against +15. The other files are within a few lines of their estimates.
- At landing, resume after a recreated worktree was run for real only for `claude-code` (all presets were run afterwards, see After landing). The other agents were not signed in (codex, opencode, copilot) or not installed (grok, agy). Their rows say "Expected", "Unknown" or "not run", with what each claim rests on.

## Adjustments

- `codex delete <id>` refuses to run outside a terminal ("cannot confirm session deletion without an interactive terminal"). The preset passes `--force`. A second delete of the same id fails with "failed to delete session", not with not-found. For that reason `deleteCodexSession` checks the rollout files (`sessions/` and `archived_sessions/`) before it calls the CLI.
- Codex 0.179 also keeps SQLite state and compressed `.jsonl.zst` rollouts. `sessionExists` reads only the rollout file names under `sessions/`. A thread migrated to paginated history could therefore give a false negative (a new session), never a false positive.
- OpenCode 1.19 stores sessions in SQLite (`opencode.db`), not in files. `opencode session list` turned out to be scoped by project and unreliable from another folder. `opencode export <id>` finds a session by id from any folder, so `sessionExists` uses it, with a large `maxBuffer`.
- Copilot 1.0.129 documents `COPILOT_HOME` and `session-state/<session-id>/` (`copilot help config`). Deleting the folder leaves a stale row in the `session-store.db` index.
- agy documents no storage path. Both exports use the documented `agy conversations` subcommands and run in the workspace when it exists. Exact first-column id matching keeps `sessionExists` from matching a prefix.

## Review

Problems found and fixed:

- **`antigravity` `deleteSession` reported data as deleted when it was not, once the workspace was removed.** This is an implementation error; the spec doesn't cover a cwd-scoped CLI. `agy` scopes conversations to the folder it starts in ([docs](https://antigravity.google/docs/cli/conversations.md), "Workspace scoping"). When the workspace is gone, the helper ran `list` from the process's current folder and didn't see the id. It then resolved as "unknown id", so the conversation was left with no D14 warning. This is the common case: a record replaced for "other workspace path", or one swept after its worktree was removed. Fix (`utils/antigravitySession.js`): an id that isn't listed resolves only when the workspace exists. When the workspace is gone, the helper throws, so the caller logs "agent data left". It still deletes when `agy` lists the id from the current folder.
- **`antigravity` `deleteSession` resolved when `clean` skipped the conversation.** This is an implementation error. The docs say `clean` skips a conversation that is open in another process. The helper now lists again after `clean` and throws if the id is still listed.
- Tests (`session.unit.test.ts`): the fake `agy` now lists ids only from a scope folder (`FAKE_SCOPE`) and can keep ids on `clean` (`FAKE_KEEP`). New cases cover:
  - resume after the workspace is recreated at the same path;
  - a removed workspace with the id not listed, which throws and leaves the data;
  - a removed workspace with the id still listed, which deletes it;
  - `clean` leaving the id listed, which throws.

  Against the previous helper, 3 of these cases fail. `resume-results.md` now states the new `deleteSession` behaviour in the antigravity row.

Checked and found sound:

- **Crash, timeout, signal:** every CLI call has the 30 s `execFileIgnoreStdin` timeout. A killed or timed-out call throws, and the caller logs it after the record has already left the registry (D14). A kill -9 mid-delete leaves agent data and no record, which is what D14 accepts.
- **Concurrent deletes:** for grok, copilot and the agy list check, an id already gone resolves. A second concurrent `codex delete` can fail with "failed to delete session" after its rollout check passed. That gives a spurious "agent data left" warning, never lost data. Accepted.
- **`sessionExists` never true for an absent session:**
  - codex uses the `-<id>` suffix on rollout names, and ids are full UUIDs;
  - copilot and grok use exact folder names, with path separators and `..` refused;
  - opencode uses `export` with an exact id;
  - agy compares the exact first column.
- **Storage locations** come from `CODEX_HOME`, `COPILOT_HOME` and `GROK_HOME`, never from prompt options.
- **Preset sync:** presets are reinstalled on a CLI version change (`ensurePresetCommandsInstalled`, `CLI_VERSION`). The new `utils/` helpers ship with them, so no other code breaks a rule the spec adds.
- **A `sessionExists` that throws** makes `agent.session()` throw (`createCliAgent/main.ts:385`). That is the named-sessions behaviour, not changed here.
- **Tests call the imported preset modules** with `{ sessionId, workspacePath }` and pass without any agent installed. The full CLI suite (1678 tests) and `npm run check-types` pass.
- **Scope:** only `@lumpcode/cli` preset files, the tests and the ticket folder changed. `codex` deletion of a thread with no rollout file (one migrated to SQLite) is skipped without a warning, and `learnings.md` already records this; it can't be verified without a signed-in codex.

## After landing

Commits `e2e44aab` and `8581d91e`, on `feature/lump-sessions`. Every preset was run with real prompts: prompt in a worktree, worktree removed and re-added at the same path, `sessionExists`, second prompt, `deleteSession`. All six resume. That run found two bugs the fake CLIs could not show:

- **`codex` and `opencode` worked in the project root, not the worktree.** `createCodexSession` and `createOpenCodeSession` ignored `workspacePath`, so the bootstrap call ran in the CLI's own folder. Both agents keep the folder a session was created in, even when it is resumed from another one. Fix: the bootstrap call runs in `workspacePath`, as `createAntigravitySession` did. Test: `createSessionWorkspace.unit.test.ts`. The Codex helper dates from 2026-07-27, so 0.11.0 probably has the bug.
- **OpenCode 2.x has no `opencode export`** (it is `opencode session export`), so `sessionExists` threw. Fix: try the 1.x command, and fall back when it is refused with "Unexpected positional argument". Only 2.6.6 was run for real after the fix.

What to keep: a preset whose agent picks its session id needs one real run that checks where the agent writes a file, not only that the id resumes. A recall question alone is weak evidence: Codex answered `UNKNOWN` in most runs while its stored history held the answer.
