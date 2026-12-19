# Learnings

## Expected

`desc.yml` (stages `[impl]`), `requirements.md` and `expect.yml` asked for these changes (there is no `testPlan.md`):

- Grok preset: an async `grokSessionExists` (`GROK_HOME || ~/.grok`, checking `agent-host/sessions/<id>` and `sessions/<encoded-cwd>/<id>`), so the second prompt passes `--resume` and not `--session-id`. A stateful 2.0.21 `streaming-json` presenter (`createGrokEventPresenter`) with no `presentCursorLine` import.
- `claudeCodeSessionExists` moves to `node:fs/promises` and is awaited in `claude-code.js`.
- Cursor removed directly in 0.12.0: the preset, its helpers, the `Cursor*` types and re-exports, `cursorConfigDir`, the deprecation machinery and `CommandConfigPaths.logger`. A new `removedPresetMessage('cursor')` gives the exact migration line. The load fails only when the resolved path does not exist, so custom `commands/cursor.*` modules still load.
- `claude-code` becomes the coded default. Setup gets a `grok` / Grok Build row. Grok replaces Cursor in docs, the skill, the website (install prompt, copy, SEO), `AGENTS.md`, memory and `presetSmoke`. `migrate-0-12.md` gets a "cursor becomes grok" section and a prompt step.
- Validation: build, check-types, CLI and website tests, and a real temp-fixture `presetSmoke` run with grok and two prompts.

## Landed

This is the working-tree change; the marker commit does not exist yet.

- **Grok and Claude presets**:
  - New `utils/grokSessionExists.js`.
  - `grok.js` and `claude-code.js` await the existence check.
  - `utils/presentGrokLine.js` rewritten as `createGrokEventPresenter`.
  - `utils/claudeCodeSessionExists.js` made async.
  - New `grokSessionResume.unit.test.ts`.
  - `presentOutput.unit.test.ts` covers real 2.0.21 events: split chunks, loud/quiet tools, ignored types, error, `end` once, and a fresh presenter per call.
  - `session.unit.test.ts` drops the cursor case and the `child_process` mock; `extraArgs.unit.test.ts` drops the cursor case.
- **Removal**:
  - Deleted `cursor.js`, `utils/presentCursorLine.js` and `utils/resolveCursorConfigDir.js`.
  - Removed the Cursor types from `src/types/PresetOptions.ts`, `cli-types/src/types.ts`, `cli-utils/src/index.ts` and `cli-utils/src/presets/index.ts`.
  - `getCommandPath/main.ts` now holds `REMOVED_PRESETS` (a `Map`) and `removedPresetMessage`; the logger and deprecation code are gone.
  - `CommandConfigPaths.ts` no longer has `logger`.
  - In `jsConfigToRunLumpInput/main.ts`, `loadCommandModule` returns the removed-preset failure when `pathExists(importPath)` is false.
  - Updated tests: `getCommandPath/unit.test.ts` and `workflowConfig.unit.test.ts` (cursor load error, custom cursor module, unknown tag keeps the generic failure), plus the type tests `presetVariables.types.test.ts`, `AgentOptionsOf.types.test.ts` and `LumpAgentConfig.types.test.ts`.
- **Defaults and fixtures**:
  - `DEFAULT_STUB_COMMAND = 'claude-code'`; setup `AGENT_PRESETS` has the grok row; the `cli/package.json` keyword is now grok.
  - Updated the setup, lump-create, lump-plan, reset-presets, npm-pack and ensurePresetCommandsInstalled tests and every generic fixture test listed in `expect.yml`. The fallback test now resolves `grok` with a UUID session and `GROK_HOME` stubbed.
- **Docs**:
  - Every DOCS page in `expect.yml`.
  - The root, CLI, recipes and cli-utils READMEs.
  - The skill and its three assets.
  - `agents.md`: grok row, permissions and the allow/deny example.
  - `migrate-0-12.md`: the new section plus prompt step 7.
- **Website**: `install-prompt.md`, `site.ts`, `structuredData.ts`, `generateSeoFiles.ts`, `installPrompt.unit.test.ts` and `installPromptDryRun.unit.test.ts`.
- **Memory**: `AGENTS.md`, plus `.agents/memory` `ontology/command.md`, `domain/commands-and-presets.md`, `domain/repo-lumps.md`, `writing/website.md` and `code-conventions/cli-conventions.md`.
- **presetSmoke**: `.lumpcode/lumps/presetSmoke/config.ts`.
- **Validation passed**:
  - `npm run build` and `npm run check-types`.
  - CLI tests: 198 files, 1620 tests.
  - cli-utils tests: 10 files, 74 tests.
  - Website tests: 4 files, 36 tests.
  - `test:e2e:ci`: 17 files passed, 1 skipped.

## Gap

- **Real smoke not run.** `grok` is not installed on the machine that ran this stage (no binary and no `~/.grok`). The temp-fixture `presetSmoke` grok run with two prompts (acceptance criterion 8) is still to do on a machine with Grok Build signed in. The presenter tests use the 2.0.21 event shapes from `requirements.md`, not a captured live stream.
- **Files outside `expect.yml`**:
  - `.lumpcode/templates/main.ts`: a comment changed from "Cursor's `--force`" to "Grok Build's `--always-approve`".
  - `DOCS/start/overview.md` and `DOCS/start/software-factory.md`: their agent lists named Cursor and now name Grok Build.
- **`presetSmoke` scope** (+7 instead of +3): it now sends a second `session.prompt` in the same session, so a run proves `--resume`. Before this change the lump sent only one prompt.
- **`removedPresetMessage`** uses a `Map`. The CLI's TypeScript target rejects `Object.hasOwn`, and a plain object lookup would return values for keys like `toString`.
- **Smaller than estimated**:
  - `presentGrokLine.js` (+59 vs +95) and the `agents.md` / `migrate-0-12.md` rewrites.
  - `session.unit.test.ts` only lost lines (-41 / +0): removing the cursor case and the mock needed no new lines.
  - `CommandConfigPaths.ts` has no replacement comment (-4 / +0).
  - `site.ts` has no separate git-write paragraph to update; the one trust sentence now says "Grok Build runs with --always-approve".
- **Not changed** (out of scope): `cursor` mentions in articles, videos, completed backlog items, `scripts/explanation-workflow.unit.test.mjs` (fake sessions), `@lumpcode/core` and `@lumpcode/recipes`.

## Review

### Problems found

- **A killed grok call glued the next marker onto its text.** The grok presenter writes token chunks raw and closes the line only on the `end` event. A timeout, a signal or a crash ends the call with no `end`, so the transcript read `Half a sent✗ timed out`. The next prompt header and `· log:` lines were glued on the same way. Cause: a spec gap; the presenter table covers `end` but not a call that never sends one, and Claude Code's presenter never left a line open. Fix: `createLiveStepOutput` (`utils/lumpTranscriptFilePath/liveStepOutput.ts`) tracks whether the last write ended a line. It starts each call header, `✗ timed out` / `✗ exit`, log line and workflow-end line on a new line. Test: "starts the next marker on its own line when a call stops mid-line" in `liveStepOutput.unit.test.ts` (it fails without the fix). This file is outside `expect.yml`.

### Checked and sound

- Crash between prompts: the next prompt resumes only if Grok wrote the session folder before the kill, and creates the session otherwise. Both are correct, since the check reads Grok's own state on each call and caches nothing.
- Concurrent prompts in one session: both see no session and pass `--session-id`, so the second fails "in use". This already happened with claude-code, and the spec is silent (sessions are per context and sequential in practice).
- Removed-preset load: the agent-tag preload and runtime `agent({ command: 'cursor' })` calls both go through `loadCommandModule` (`jsConfigToRunLumpInput/main.ts:444`). The only other `getCommandPath` caller, setup's custom-tag check, rejects `cursor` because the path is missing.
- A stale `cursor.js` in the installed presets folder cannot bypass the error. That folder is keyed by CLI version, and the 0.12.0 bundle never contained cursor.
- No source file still references `claudeCodeSessionExists` synchronously, or imports the deleted cursor helpers or types.
- Tests attack behavior: real temp `GROK_HOME` folders for both layouts and for another id; the exact error string; a custom project `cursor.js` loading; an unknown tag keeping the generic failure.
- Spec choice: the custom-module check uses "resolved path exists" rather than "a custom candidate matched". This matches the spec's "only when the resolved path does not exist".
- Scope: the template comment and the two `DOCS/start` pages outside `expect.yml` are consistent with "list grok everywhere cursor was". The second `presetSmoke` prompt serves acceptance criterion 8.
- Still open: the real `presetSmoke` grok run (criterion 8). Also, a non-JSON line on grok's stdout or stderr in the middle of a text line would still join that line; no such output is known from 2.0.21.
- Validation after the fix: CLI tests (198 files, 1621 tests) and `npm run check-types` pass.
