# Requirements: Preset version sync

| Field | Value |
| --- | --- |
| **Backlog** | `preset-version-sync` · priority **23** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | None. First of the chain; `removed-fields` depends on it |
| **Packages** | `@lumpcode/cli` (`ensurePresetCommandsInstalled`, `getCommandPath`, `reset-presets`, `scripts/postinstall.mjs`) |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

`~/.lumpcode/commands/presets/` holds one copy of the shipped presets for every installed CLI. `scripts/postinstall.mjs` overwrites it, but skips on `--ignore-scripts`, `CI=true`, or a monorepo checkout, and `ensurePresetCommandsInstalled` (every config load) only copies missing files. So 0.12 can load 0.11 presets, whose contract changed (decision 16), and two installed versions overwrite each other's presets.

## Goals

Implement parent [decision 17](../../requirements.md#key-decisions):

1. **One path helper.** `resolveInstalledPresetsDir({ globalConfigFolderPath, version })` returns `<globalConfigFolderPath>/commands/presets/<version>`. Its owner is `src/utils/ensurePresetCommandsInstalled/installPresetCommands.mjs` (plain ESM, so `postinstall.mjs` imports it from `dist/installPresetCommands.mjs`), declared in `installPresetCommands.d.ts` and re-exported by `ensurePresetCommandsInstalled/main.ts`. Every reader and writer of installed presets goes through it: `installPresetCommands`, `getCommandPath`, `reset-presets`. The version is `CLI_VERSION` (`src/utils/cliVersion`) in the CLI and `version` from `<pkgRoot>/package.json` in `postinstall.mjs`, the same file.
2. **Install.** `installPresetCommands` takes a required `version` and writes presets and `utils/` into the versioned folder, with today's logic: copy missing files only, unless `overwrite`.
3. **Read.** `getCommandPath` looks up the preset tier in `resolveInstalledPresetsDir({ globalConfigFolderPath, version: CLI_VERSION })`. The local and global override tiers (`commands/<tag>.ts|js`) do not change. Preset `utils/` imports are relative (`./utils/x.js`, no bare specifiers), so they resolve inside the versioned folder with no change.
4. **On load.** `ensurePresetCommandsInstalled` takes `version = CLI_VERSION` (tests pass another) and calls `installPresetCommands` with it. A missing folder is installed whole; an existing one gets its missing files. No `.version` file, no comparison, no log line.
5. **`postinstall` and `reset-presets`.** `postinstall.mjs` writes the versioned folder with `overwrite: true`. `reset-presets` rewrites the current version's folder and its message names it: `Reinstalled shipped preset command modules into <folder>.`; its description says `~/.lumpcode/commands/presets/<version>/`.
6. **Leave the rest.** The 0.11 files at the root of `commands/presets/` stay, unread. Old version folders are not pruned.

### Concurrency

No temp files, no lock. Two processes installing the same missing folder copy identical bytes, so the last write wins harmlessly. One window remains: process B may skip a file process A has created but not finished copying. B imports a preset only at the first agent call, after its config load, by when A's copy of a few KB is done. That window is accepted.

## Testing strategy

Integration tests with the real shipped presets, every `globalConfigFolderPath` under `os.tmpdir()`, never the real `~/.lumpcode`. The upgrade scenario: a `0.11.0` folder and root `presets/cursor.js` with custom content, then `ensurePresetCommandsInstalled({ version: '0.12.0' })` installs `0.12.0/` equal to the bundle and leaves both untouched. `getCommandPath` resolves `cursor` to the `CLI_VERSION` folder and ignores root `presets/cursor.js`. The packed `postinstall.mjs` writes `presets/<package.json version>/`.

## Acceptance criteria

- After an upgrade without postinstall, the first config load installs the new version's presets, and an older CLI's presets folder is untouched (parent criterion).
- A shipped preset tag resolves only from `commands/presets/<CLI_VERSION>/`.
- `reset-presets` rewrites only the current version's folder.
- No code builds the installed presets path except `resolveInstalledPresetsDir`.
