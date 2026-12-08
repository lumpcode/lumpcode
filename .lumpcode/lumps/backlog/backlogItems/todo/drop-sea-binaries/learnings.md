# Learnings

## Expected

`desc.yml` and `requirements.md` (no `testPlan.md` or `expect.yml`): npm-only distribution. Remove every `isSea()` / `node:sea` path (`transpileTypeScriptToCachedMjs`, `resolveImportable`, `resolveBundledAssetPath`, `spawnDetachedLumpcodeWithPidFile`), the launcher's `vendor/` branch, the postinstall binary download (preset reinstall stays), the SEA, native binary, esbuild sidecar and install scripts, `build:sea*` in `package.json`, SEA build, binary test and artifacts in `build-cli.yml` (release keeps generated notes, no `files`), and the SEA ignores in `.gitignore`. E2E runs the Node runner on Linux, macOS and Windows.

## Landed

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
