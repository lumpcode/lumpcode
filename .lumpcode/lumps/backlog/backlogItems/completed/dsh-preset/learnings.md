# Learnings

## Expected

`desc.yml` (stage `impl`, after `lump-sessions`) and `requirements.md` asked for a shipped `deepseek-harness` preset (DeepSeek Harness 0.2.2-rc.5; code keeps `Dsh*` type and `dsh*` helper names) that implements the `lump-sessions` contract:

- `createSession` bootstraps with `dsh headless --json -- "Respond with OK only."` in the workspace and reads the `session` event's id.
- `command` builds `dsh headless --json --session-id <id> [permissions] [extraArgs] -- <prompt>`, never passes `model`, and returns `null` for a blank prompt.
- Permission defaults are always explicit: `--permission-mode workspace-write --approval-policy never`, plus `--add-dir` for each `addDirs` entry.
- `presentOutput` shows `text` at both levels and `tool_call` at `loud` only.
- `sessionExists` / `deleteSession` work on `<DSH_HOME|~/.dsh>/sessions/<projectKey(realpath)>/<encodeSegment(id)>/`.
- The work also covers types, setup detection, the keyword, tests, docs, the website install prompt, the skill and memory.

The item has no `testPlan.md` or `expect.yml`.

## Landed

Working tree, no marker commit yet.

- New preset: `packages/apps/cli/src/presets/commands/deepseek-harness.js`. New helpers in `utils/`: `createDshSession.js`, `parseDshSessionId.js`, `resolveDshArgs.js`, `presentDshLine.js`, `dshSession.js`.
- New tests in `utils/`: `createDshSession.unit.test.ts` (a fake `dsh` on `PATH` checks argv and cwd), `parseDshSessionId.unit.test.ts`, `resolveDshArgs.unit.test.ts`, `dshSession.unit.test.ts` (temp `DSH_HOME`, a symlinked workspace, canonical, lock-only and noncanonical logs, an `EACCES` throw).
- Extended tests: `session.unit.test.ts` (`deepseek-harness` preset row and session exports), `extraArgs.unit.test.ts` (`extraArgs` before `--`), `presentOutput.unit.test.ts` (dsh event table).
- Types: `src/types/PresetOptions.ts` adds `DshAgentPermissions`, `DshPresetOptions` and `PresetOptionsByTag['deepseek-harness']`. They are re-exported from `cli-types/src/types.ts`, `cli-utils/src/index.ts` and `cli-utils/src/presets/index.ts`. Type tests: `presetVariables.types.test.ts`, `AgentOptionsOf.types.test.ts`, `LumpAgentConfig.types.test.ts`.
- Setup: `AGENT_PRESETS` in `src/commands/setup/main.ts` gains the `deepseek-harness` tag entry, with a new detection test in `setup/testing/general.unit.test.ts`. `ensurePresetCommandsInstalled/unit.test.ts` now expects `deepseek-harness.js`, and `package.json` gains the `deepseek-harness` keyword.
- Docs: `DOCS/author/agents.md` (tag list, presets table, model rule, git-write note, sessions row, permissions row, `extraArgs` position, unattended DeepSeek Harness note), `DOCS/config/lump.md`, `DOCS/reference/troubleshooting.md`, `DOCS/start/first-pr.md`, `website/app/assets/install-prompt.md`, `.agents/skills/lumpcode/SKILL.md`, `.agents/memory/domain/commands-and-presets.md`, `.agents/memory/ontology/command.md`.
- Validation: `npm run check-types` passes, and the `@lumpcode/cli` unit and type tests pass (212 files, 1745 tests). The `cli-utils` preset type tests pass too.

## Gap

- The initial lump run did not run the real smoke test (acceptance criterion 5; `dsh` was not installed there). Verified afterwards on a machine with `dsh` 0.2.2-rc.5: a real `presetSmoke` run through the built CLI passed (two prompts in one session, loud feed showed tool lines and text, `OVERVIEW.md` was written with the follow-up summary, the branch was pushed, and the ephemeral session was deleted), and a direct preset check confirmed `sessionExists` / `deleteSession` plus resume after removing and recreating the worktree at the same path (the resumed prompt remembered a codeword from the earlier prompt). The docs resume row now says "Yes, verified".
- dsh's behavior was checked against its published npm packages (`@deepseek-ai/dsh-session-persistence-jsonl`, `dsh-home-paths`, `dsh-headless`, all at 0.2.2-rc.5), not against a running binary. Those packages confirmed:
  - the `projectKey` / `encodeSegment` code
  - the `--json` event shapes (`session`, `status`, `thinking`, `text`, `tool_call`, `tool_result`, `final`)
  - the headless flags
  - the `DSH_HOME` rules
- The headless help names the profile as `dsh --profile headless`. The preset uses `dsh headless` as the requirements say; the real smoke run confirmed it works.

## Adjustments

- The dsh home resolution follows `dsh-home-paths`. A blank `DSH_HOME` falls back to `~/.dsh`, and `~`, `~/` and `~\` are expanded. Any other value is `path.resolve`d, because dsh resolves its root to an absolute path.
- A canonical log is `session.jsonl` or `session.v<N>.jsonl` (N ≥ 1, no leading zero), each optionally with `.zstd`. `session.v0.jsonl`, `session.v01.jsonl` and temp files do not count, matching dsh's `parseGenerationLogFilename`.
- After changing `cli-types` exports, `cli-utils` type checks resolve `@lumpcode/cli-types` from its build. `npm run build -w=@lumpcode/cli-types` had to run before `npm run check-types` passed.

## Review

### Problems found

- **`deleteSession` silently left the data of a removed workspace.** Cause: ambiguous spec. It says "missing workspace ... resolves without error", and the implementation read that as "do nothing" (`resolveSessionDir` returned `null` when `realpath(workspacePath)` failed with `ENOENT`). That is the usual case for the sweep (dead owner, finished context) and `session-delete`: they run after teardown has removed the worktree. So dsh data was never deleted there, and nothing was logged (the other presets scan every project folder, and `agy` throws "data left"). Fix: `utils/dshSession.js`. When the workspace is gone, `deleteDshSession` computes the project key from the realpath of the closest existing parent plus the missing segments. That is the path dsh realpath'd when it created the session. `dshSessionExists` still returns false for a missing workspace, as the spec says (a session only resumes in its existing workspace). Test: `dshSession.unit.test.ts`, "deletes the session of a removed workspace…" (a symlinked parent with the worktree removed). It fails without the fix. The memory line in `domain/commands-and-presets.md` was updated to match.

### Checked and sound

- Crash, kill or timeout during the bootstrap: a dsh session made by a `createSession` that never returned stays unrecorded. That is a contract-wide gap shared by every generated-id preset, not a dsh one.
- Concurrent deletions (the sweep child and `session-delete`) and deleting a session a live dsh still holds: `rm` with `force` resolves either way, and D11 accepts it. A `session.lock` that a killed dsh leaves behind does not make `sessionExists` true. Whether dsh resumes past a stale lock needs the real smoke test.
- Path safety: `encodeSegment` escapes `/`, `~`, `.` and `..`, so no session id can delete outside its project folder (tested with `weird id/..`).
- The UUID fallback (`createCliAgent/main.ts:245`) only applies without `createSession`, so dsh never receives an id it did not create.
- Outside code: no other preset list misses `deepseek-harness`. The generated `website/public/install-prompt.md` and `llms-full.txt` are gitignored build output.
- Tests attack behavior: a fake `dsh` on `PATH` checks the bootstrap's argv and cwd, a temp `DSH_HOME` with a symlinked workspace covers lock-only and noncanonical logs, and `EACCES` must throw.
- Spec coverage: the command argv, permission defaults, `extraArgs` before `--`, the ignored `model`, the `null` blank prompt, the presenter table, types, setup, docs, install prompt, skill and memory all match. The real smoke test (criterion 5) is recorded under Gap.
- Not asked for but harmless: `resolveDshHome` resolves a relative `DSH_HOME` to an absolute path, as dsh does. The `permissionMode` blank check trims, but a valid value is passed through unchanged.
