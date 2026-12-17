# Learnings

## Expected
`desc.yml` (priority 23, sub-ticket of `lean-api`) and `requirements.md` (parent decision 17): shipped presets are installed into `~/.lumpcode/commands/presets/<cliVersion>/` through one helper, `resolveInstalledPresetsDir({ globalConfigFolderPath, version })`. `installPresetCommands` takes a required `version`. `ensurePresetCommandsInstalled` defaults `version` to `CLI_VERSION`. `getCommandPath` reads the preset tier only from the `CLI_VERSION` folder. `postinstall.mjs` and `reset-presets` write the versioned folder, and the `reset-presets` message names it. The 0.11 root files stay in place and are never read. Old version folders are not pruned. There is no lock and no temp file.

`expect-test.yml`: write the tests first with the real shipped presets and folders under `os.tmpdir()`, in four test files (`ensurePresetCommandsInstalled/unit.test.ts` -10/+60, `getCommandPath/unit.test.ts` -8/+18, `reset-presets/unit.test.ts` -14/+25, `npm-pack-postinstall.unit.test.mjs` +5). Also delete the stale fixture `global-config/commands/presets/` folder (5 presets and 11 utils). There is no `testPlan.md` or `expect.yml`. This stage writes skipped tests and does not create `testPlan.md`.

## Landed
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

## Gap
- `getCommandPath/unit.test.ts` falls back to the root `commands/presets/` while `resolveInstalledPresetsDir` is missing (`resolveInstalledPresetsDir?.(...) ?? root`), so its live precedence and deprecation cases keep running. The impl stage removes that fallback.
- The postinstall assertion is a separate skipped test, not 5 lines inside the live test. A version assertion inside the live test would fail before impl. This puts the file at +12 instead of the estimated +5.
- `ensurePresetCommandsInstalled/unit.test.ts` is at +125 against the estimated +60. The difference is the `expectFolderEqualsBundle` helper and one test per listed scenario.
