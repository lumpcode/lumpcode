# Learnings

## Expected

`desc.yml` and `requirements.md` (no `testPlan.md` or `expect.yml`): npm-only distribution. Remove every `isSea()` / `node:sea` path (`transpileTypeScriptToCachedMjs`, `resolveImportable`, `resolveBundledAssetPath`, `spawnDetachedLumpcodeWithPidFile`), the launcher's `vendor/` branch, the postinstall binary download (preset reinstall stays), the SEA, native binary, esbuild sidecar and install scripts, `build:sea*` in `package.json`, SEA build, binary test and artifacts in `build-cli.yml` (release keeps generated notes, no `files`), and the SEA ignores in `.gitignore`. E2E runs the Node runner on Linux, macOS and Windows.

## Landed

### impl stage (working tree; marker commit not created yet)

27 files, about +90 / −1374. No test was skipped, so there was nothing to unskip; the test work listed under testImpl below was done here.

- SEA branches removed: `src/utils/transpileTypeScriptToCachedMjs/main.ts` (only `import('esbuild')` remains; the `execFile` path, `configureEsbuildBinaryPath`, `ESBUILD_BINARY_PATH` and the `stderr` error branch are gone), `resolveImportable/main.ts` (always the `file://` URL through the indirect `import()`; Vitest branch kept), `resolveBundledAssetPath/main.ts` (bundled path, else dev path), `spawnDetachedLumpcodeWithPidFile/main.ts` (always Node + `process.argv[1]`).
- `bin/lumpcode.js`: always spawns Node with `dist/index.js`; no `vendor/` lookup.
- `scripts/postinstall.mjs`: preset reinstall and skip rules only; no download, `LUMPCODE_SKIP_BINARY` gone.
- Deleted: `scripts/native-binary.mjs`, `native-binary.unit.test.mjs`, `esbuild-sidecar.mjs`, `esbuild-sidecar.unit.test.mjs`, `build-sea.sh`, `build-sea.ps1`, `install.sh`, `install-local.sh`.
- `package.json`: `build` = `clean` + `build:bundle`; `clean` = `rm -rf dist`; removed `build:sea`, `build:sea:windows`, `install-bin:local:beta`, `test:e2e:node`, `test:e2e:ci:node`, and the two deleted scripts from `files`.
- E2E: `scripts/run-e2e.mjs` only builds the bundle (`--ci` forces it) and sets `LUMPCODE_E2E_CLI_ENTRY` to `bin/lumpcode.js`; `src/e2e/harness/resolveE2eCliInvocation.ts` always returns Node + entry (default `bin/lumpcode.js`, `runner` field and `LUMPCODE_E2E_RUNNER` / `LUMPCODE_E2E_BINARY` removed); `e2eCli.ts` doc comment.
- Tests adapted: `resolveBundledAssetPath/unit.test.ts` (SEA mock and case removed), `resolveE2eCliInvocation.unit.test.ts` (default is the Node launcher; env override case), `npm-pack-postinstall.unit.test.mjs` (chain is `postinstall.mjs` only, native-binary import test deleted, postinstall runs with an isolated `HOME`/`USERPROFILE` and asserts the "reinstalled N preset command module(s)" log).
- `.github/workflows/build-cli.yml`: renamed "Build CLI"; matrix `ubuntu-latest`, `macos-latest`, `windows-latest`; one step runs `npm run test:e2e:ci` (builds the bundle) with isolated home; no SEA build, binary test or artifact upload; `release` keeps `softprops/action-gh-release` with generated notes, no `files`, no download step.
- `.gitignore`: removed the `packages/apps/cli/bin/*` / `!bin/lumpcode.js` / `vendor/` block.
- Docs: `DOCS/publishing.md`, `packages/apps/cli/README.md` (dev test line), `.agents/memory/domain/distribution.md`, `.agents/memory/code-conventions/build-and-release.md`. `IDEAS.yaml` unchanged (`stable-native-binaries` already blocked).

### testImpl stage

testImpl adds no test. The first run wrote a 259-line contract file (`drop-sea-binaries.unit.test.mjs`) plus skipped blocks in `npm-pack-postinstall` and `resolveE2eCliInvocation`. A review reverted them: they checked that files, tokens and config lines were gone. Such tests pass forever once the code is deleted, protect no behavior, and the token scan (`isSea`, `node:sea`) would break later on unrelated code.

Test work for the impl stage, in the same commit as the code it covers:

- Delete `scripts/native-binary.unit.test.mjs` and `scripts/esbuild-sidecar.unit.test.mjs` with their scripts.
- `src/utils/resolveBundledAssetPath/unit.test.ts`: remove the `node:sea` mock and the SEA case.
- `scripts/npm-pack-postinstall.unit.test.mjs`: drop `native-binary.mjs` and `esbuild-sidecar.mjs` from the expected tarball paths, delete the "loads native-binary from the extracted pack" test, and drop `LUMPCODE_SKIP_BINARY` from the postinstall run (it must still reinstall presets).
- `src/e2e/harness/resolveE2eCliInvocation.unit.test.ts`: the default changes, so adapt rather than add. "resolves SEA binary invocation by default" becomes "resolves the Node launcher by default"; the `LUMPCODE_E2E_RUNNER=node` case merges into it.
- Run `npm run test -w=@lumpcode/cli` and `npm run test:e2e:ci`. The remaining Node-path tests are the regression net.

## Rule: tests when a feature is removed

- Remove the tests of the removed code, and adapt the tests whose expected behavior changes (a new default, a smaller tarball). Never add a test that asserts something is absent: a deleted file, a forbidden token, a missing `package.json` script or CI line.
- What must keep working (here: the launcher runs `dist/index.js`, postinstall reinstalls presets, E2E on three OSes) is already covered by existing behavior tests. Add one only when that behavior has no test yet.
- A removal ticket's `desc.yml` should use `stages: [manualReq, impl]` (or `[impl]`). A `testImpl` stage pushes the agent to write tests where the right move is to delete some. When `testImpl` is kept, it lists the tests to delete or adapt in `learnings.md` and commits no test.

## Gap

- Recipe follow-up, outside this ticket: the `featureBacklog` testImpl prompt should state the removal rule above, so a removal ticket that keeps `testImpl` does not produce absence tests.
- The first run did not execute any test: running commands needed approval that was not given. An unattended testImpl that cannot run `npm run test` should say so in its result, not only in `learnings.md`.
- impl: same limit. `npm run check-types`, `npm run test -w=@lumpcode/cli`, `npm run test:e2e:ci` and `npm install --package-lock-only` all needed approval that was not given, so nothing was run. Acceptance criteria 2–5 (build output, packed global install, CI on three OSes, tag release) are unverified; the reviewer or CI must run them. Criterion 1 (grep) passes.
- impl: `postject` stays in `packages/apps/cli` devDependencies. It is unused now, but dropping it needs a lockfile update that could not be run. Follow-up: remove it with `npm i`.
- impl, beyond the table: removed `test:e2e:node`, `test:e2e:ci:node` and `install-bin:local:beta` (they duplicated or pointed at deleted scripts), and the `runner` field of `E2eCliInvocation`. The CI matrix lost the arm64 Linux and Intel macOS runners, which existed only for per-arch binaries.
