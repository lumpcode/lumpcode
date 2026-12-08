# Learnings

## Expected

`desc.yml` and `requirements.md` (no `testPlan.md` or `expect.yml`): npm-only distribution. Remove every `isSea()` / `node:sea` path (`transpileTypeScriptToCachedMjs`, `resolveImportable`, `resolveBundledAssetPath`, `spawnDetachedLumpcodeWithPidFile`), the launcher's `vendor/` branch, the postinstall binary download (preset reinstall stays), the SEA, native binary, esbuild sidecar and install scripts, `build:sea*` in `package.json`, SEA build, binary test and artifacts in `build-cli.yml` (release keeps generated notes, no `files`), and the SEA ignores in `.gitignore`. E2E runs the Node runner on Linux, macOS and Windows. This stage (testImpl): skipped tests only.

## Landed

testImpl, no marker commit yet. Working-tree changes:

- `packages/apps/cli/scripts/drop-sea-binaries.unit.test.mjs` (new, all `describe.skip`): repo contract. No `node:sea`, `isSea`, `ESBUILD_BINARY_PATH`, `LUMPCODE_SKIP_BINARY` in git-tracked files under `packages/apps/cli`; the 8 scripts are deleted; `package.json` has no `build:sea*`, `build` is `npm run clean && npm run build:bundle`, `clean` has no binary or sidecar globs, `files` ships `scripts/postinstall.mjs` only, no `postject`; `bin/lumpcode.js` copied into a temp package runs `dist/index.js` with Node even when `vendor/.installed` and a vendor binary exist; `postinstall.mjs` copied into a temp package with a fake `dist/installPresetCommands.mjs` reinstalls presets and creates no `vendor/`; `run-e2e.mjs` reads no `LUMPCODE_E2E_BINARY` and builds no SEA; `build-cli.yml` has no `build-sea`, binary path, upload/download artifact, runs `npm run test:e2e:ci` on ubuntu, macos and windows, and the release job has `generate_release_notes: true` and no `files:`; `.gitignore` has no SEA block or `cli/vendor/` line and `bin/lumpcode.js` stays tracked.
- `packages/apps/cli/scripts/npm-pack-postinstall.unit.test.mjs`: new `describe.skip` block. The tarball has no `native-binary.mjs` / `esbuild-sidecar.mjs` and only `bin/lumpcode.js` under `bin/`; postinstall from the extracted pack (temp `HOME`, verbose) logs a preset reinstall, never mentions a native binary, creates no `vendor/`.
- `packages/apps/cli/src/e2e/harness/resolveE2eCliInvocation.unit.test.ts`: one `it.skip`. With `LUMPCODE_E2E_RUNNER` unset, the harness resolves the Node launcher and ignores `LUMPCODE_E2E_BINARY`.

The tests were not run in this session: running commands needed approval that was not given. Run `npm run test -w=@lumpcode/cli` to check that the skipped files load.

## Gap

- `resolveBundledAssetPath`, `spawnDetachedLumpcodeWithPidFile` and `transpileTypeScriptToCachedMjs` got no new unit tests. Under Vitest `isSea()` is already false, so a behavior test would pass today. The contract test's source scan covers removing the branches. The implementation stage must delete the SEA case and the `node:sea` mock from `resolveBundledAssetPath/unit.test.ts`. Otherwise the scan flags it.
- Beyond the requirements: the `resolveE2eCliInvocation` harness test (the requirements only name `run-e2e.mjs`), and dropping `postject` from devDependencies (used only by `build-sea.sh` / `build-sea.ps1`).
- The existing `npm-pack-postinstall` tests that list `native-binary.mjs` / `esbuild-sidecar.mjs` and set `LUMPCODE_SKIP_BINARY` stay as they are. The implementation stage replaces them with the skipped block, and the contract scan fails until it does.
