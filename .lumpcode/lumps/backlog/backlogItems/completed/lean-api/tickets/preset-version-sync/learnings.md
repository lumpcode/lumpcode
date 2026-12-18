# Learnings

## Expected
### testImpl stage
`desc.yml` (priority 23, sub-ticket of `lean-api`) and `requirements.md` (parent decision 17): shipped presets are installed into `~/.lumpcode/commands/presets/<cliVersion>/` through one helper, `resolveInstalledPresetsDir({ globalConfigFolderPath, version })`. `installPresetCommands` takes a required `version`. `ensurePresetCommandsInstalled` defaults `version` to `CLI_VERSION`. `getCommandPath` reads the preset tier only from the `CLI_VERSION` folder. `postinstall.mjs` and `reset-presets` write the versioned folder, and the `reset-presets` message names it. The 0.11 root files stay in place and are never read. Old version folders are not pruned. There is no lock and no temp file.

`expect-test.yml`: write the tests first with the real shipped presets and folders under `os.tmpdir()`, in four test files (`ensurePresetCommandsInstalled/unit.test.ts` -10/+60, `getCommandPath/unit.test.ts` -8/+18, `reset-presets/unit.test.ts` -14/+25, `npm-pack-postinstall.unit.test.mjs` +5). Also delete the stale fixture `global-config/commands/presets/` folder (5 presets and 11 utils). There is no `testPlan.md` or `expect.yml`. This stage writes skipped tests and does not create `testPlan.md`.

### impl stage
`expect.yml`: implement through `resolveInstalledPresetsDir` in `installPresetCommands.mjs` (-2/+14), `.d.ts` (+3), `ensurePresetCommandsInstalled/main.ts` (-1/+4), `getCommandPath/main.ts` (-1/+3), `reset-presets/main.ts` (-2/+4), `postinstall.mjs` (+3). Unskip every skipped test; edit tests only to unskip.

## Landed
### testImpl stage
Working tree only. The marker commit for this stage does not exist yet.

- `packages/apps/cli/src/utils/ensurePresetCommandsInstalled/unit.test.ts` (+125/-9). Skipped:
  - `resolveInstalledPresetsDir` returns the versioned path.
  - The three `installPresetCommands` path cases now pass `version: '0.12.0'` and assert under the versioned folder.
  - The upgrade scenario: a `0.11.0/cursor.js` and a root `cursor.js`, both custom; `0.12.0/` ends up equal to the bundle and both custom files are unchanged.
  - An existing versioned folder: the deleted `codex.js` is restored and the custom `cursor.js` is kept.
  - `overwrite` rewrites only the given version's folder.
  - The default version is `CLI_VERSION`.
  - Two concurrent installs of a missing folder both succeed with the bundle bytes.

  The missing-bundle case passes `version` and stays live.
- `packages/apps/cli/src/utils/getCommandPath/unit.test.ts` (+38/-14). `withTempDirs` creates and returns `presetsDir` from `resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION })`. Skipped:
  - The fallback to the versioned preset.
  - The versioned candidate path when no tier exists.
  - A root `presets/cursor.js` is ignored.
- `packages/apps/cli/src/commands/reset-presets/unit.test.ts` (+39/-14). It uses a real temp folder instead of the mock. One live smoke test checks the message prefix. Skipped:
  - The `CLI_VERSION` folder is rewritten, another version's folder is unchanged, and the message is `Reinstalled shipped preset command modules into <folder>.`
  - The description names `~/.lumpcode/commands/presets/<version>/`.
- `packages/apps/cli/scripts/npm-pack-postinstall.unit.test.mjs` (+12). A skipped test runs the packed postinstall in its own `HOME` and checks `presets/<package.json version>/cursor.js`.
- Deleted `packages/apps/cli/src/utils/jsConfigToRunLumpInput/__fixtures__/global-config/commands/presets/` (5 presets and 11 utils; `seedGlobalConfigFixture` is unchanged). The full CLI suite passes without it: 1493 passed, 15 skipped. Config load already installs the bundle copies into the temp global folder.

### impl stage
Working tree only. The marker commit for this stage does not exist yet. All of it is in `packages/apps/cli/`.

- `src/utils/ensurePresetCommandsInstalled/installPresetCommands.mjs` (+12/-1): adds `resolveInstalledPresetsDir`. `installPresetCommands` takes `version` and writes into that folder. The copy-missing logic is unchanged.
- `installPresetCommands.d.ts` (+3): declares the helper and the `version` input.
- `ensurePresetCommandsInstalled/main.ts` (+5/-1): `version = CLI_VERSION` is passed through, and the helper is re-exported.
- `src/utils/getCommandPath/main.ts` (+4/-1): the preset tier uses `resolveInstalledPresetsDir` with `CLI_VERSION`.
- `src/commands/reset-presets/main.ts` (+5/-3): the message is `Reinstalled shipped preset command modules into <folder>.` and the description says `~/.lumpcode/commands/presets/<version>/`.
- `scripts/postinstall.mjs` (+3): reads `version` from `<pkgRoot>/package.json` and passes it.
- `DOCS/reference/commands.md` (+1/-1): `reset-presets` names the versioned folder.
- Tests: the four test files are unskipped. `getCommandPath/unit.test.ts` drops the root fallback in `installedPresetsDir` (+4/-6), as the testImpl stage planned.

The full CLI suite passes (1508 tests, none skipped), and so does `npm run check-types`.

## Gap
### impl stage
- `DOCS/reference/commands.md` is not listed in `expect.yml`. It was updated so the `reset-presets` docs match the real behavior.
- `src/testing/tsLumpFixtures.ts` still creates an empty root `commands/presets/` folder. It is a test fixture that does not read or write presets, so it was left as is.
- The packed-postinstall test runs `npm pack` on the existing `dist/`. It fails until `npm run build` has rebuilt `dist/installPresetCommands.mjs`.
- Line counts match the estimates to within ±2 per file.

### testImpl stage
- `getCommandPath/unit.test.ts` falls back to the root `commands/presets/` while `resolveInstalledPresetsDir` is missing (`resolveInstalledPresetsDir?.(...) ?? root`), so its live precedence and deprecation cases keep running. The impl stage removes that fallback.
- The postinstall assertion is a separate skipped test, not 5 lines inside the live test. A version assertion inside the live test would fail before impl. This puts the file at +12 instead of the estimated +5.
- `ensurePresetCommandsInstalled/unit.test.ts` is at +125 against the estimated +60. The difference is the `expectFolderEqualsBundle` helper and one test per listed scenario.

## Review
### impl stage
Problems found and fixed (working tree, not committed):

- **`setup` read the preset tier without installing it.** Cause: spec gap. Decision 17 relies on a config load to create the versioned folder, but `setup` resolves a typed custom tag through `getCommandPath` (`src/commands/setup/main.ts:583`) before any config load. On a fresh install or upgrade with `--ignore-scripts` / `CI=true`, typing a shipped tag such as `cursor` (or the unlisted `grok`) was rejected forever. Before this change, the 0.11 root folder from an older postinstall still matched. Fix: `waitForCustomCommandTag` calls `ensurePresetCommandsInstalled` once before it prompts (`setup/main.ts:574`). Test: `general.unit.test.ts` "accepts a shipped preset tag as custom tag before any config load…". It fails without the fix ("shipped preset tag was rejected").
- **`setup` resolved tags against the real `~/.lumpcode`, ignoring the injected `globalConfigFolderPath`** (`setup/main.ts:230` used the module constant). Cause: implementation error that predates this ticket, found while testing the fix above. My first test run wrote `~/.lumpcode/commands/presets/0.11.0/` on the real machine, and I deleted it. Fix: `injections.globalConfigFolderPath ?? globalConfigFolderPath`, as at line 266. The new test covers it: without this line the test passes only because the real home folder is used.

Gaps left open (spec choices, not fixed):

- **Crash during the copy.** If the process is killed (kill -9, ENOSPC) in the middle of `copyFile`, a truncated preset can be left behind. Copy-missing only checks that the file exists, so later loads never repair it; only `reset-presets` does. The spec rules out temp files and comparisons, so this is accepted. The window is a few KB per file.
- **Same version, different bytes.** A monorepo dev build shares `presets/<package.json version>/` with any other build of that version. Here `package.json` says `0.11.0` while the presets are the 0.12 ones. A dev build whose presets changed without a version bump keeps the stale copies until `reset-presets`, which matches the copy-missing behavior before this ticket. The spec is silent on this. The choice (no content check) follows its "no `.version` file, no comparison" rule.
- `.agents/memory/domain/commands-and-presets.md` still names `~/.lumpcode/commands/presets/`. That is for `update-memory`. `DOCS/author/agents.md:91` ("run `reset-presets` after an upgrade") is now only needed for customized installed presets. I left it as is.

Checked and sound:

- Concurrent installs: two copy-missing writers copy identical bytes. The only window is the one requirements.md accepts. The in-process `Promise.all` test checks the end state.
- `overwrite` (postinstall, `reset-presets`) touches only `resolveInstalledPresetsDir(version)`. Tested against a second version folder.
- The only builder of the installed path is `resolveInstalledPresetsDir`. A `git grep` for `commands/presets` outside tests finds only the helper and docs strings. `tsLumpFixtures.ts:54` creates an empty root folder that is never read.
- `getCommandPath` reads only the `CLI_VERSION` folder, and the root `cursor.js` is ignored (tested). Local and global override tiers are unchanged.
- `postinstall.mjs` reads the version from `<pkgRoot>/package.json`, the same file `CLI_VERSION` is bundled from.
- The 0.11 root files and older version folders are never written or pruned (upgrade test).
- Tests use temp folders under `os.tmpdir()`. The `setup` leak above was the only path to the real home folder.
- Results: `setup`, `reset-presets`, `getCommandPath` and `ensurePresetCommandsInstalled` suites pass (65 tests), and so does `npm run check-types`.
