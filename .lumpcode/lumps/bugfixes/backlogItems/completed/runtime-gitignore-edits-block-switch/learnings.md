# Learnings

## Expected

`desc.yml` only (no requirements.md, testPlan.md, or expect.yml). Runtime paths (run, lump-plan, the daemon, transcripts, the transpile cache) must never modify a tracked file. They write missing ignore lines to the repository's `info/exclude`, resolved through `git rev-parse --git-common-dir` so worktrees share it, and skip a line that `.gitignore` or `info/exclude` already ignores. Only setup and lump-create write the project's `.gitignore`. Cover with an integration test under `os.tmpdir()`: a run on a branch whose committed `.gitignore` lacks the lines leaves `git status` clean, and a switch to a branch with a different `.gitignore` succeeds.

## Landed

Working tree, no marker commit yet.

- `packages/apps/cli/src/utils/appendMissingGitignoreLines/main.ts`: new required `into: IgnoreFile` (`'gitignore' | 'exclude'`). `gitignore` appends to the root `.gitignore`. `exclude` appends to `<git-common-dir>/info/exclude`, or writes nothing outside a git repository. Lines already ignored (`git check-ignore --no-index`) are still skipped. The old rule (`info/exclude` only in a linked worktree, else `.gitignore`) is gone.
- `utils/writeAuthoringTypes/main.ts`: takes `into` and passes it through. `commands/run/main.ts` and `commands/lump-plan/main.ts` pass `exclude`; `commands/setup/stubAndGit.ts` and `commands/lump-create/main.ts` pass `gitignore`.
- `utils/lumpTranscriptFilePath/main.ts` (transcript writer) and `utils/transpileTypeScriptToCachedMjs/cache.ts` (transpile cache): `exclude`.
- Test fixtures `testing/createRemoteTestProject.ts` and `testing/multiBranchFixtures.ts`: `gitignore` (they simulate a setup that commits `.lumpcode/local.json`).
- Tests: new `commands/run/integration.test.ts` runs the `run` handler with a fake `LUMPCODE_LIBRARY_DIR`, using a runner stub that calls the real transcript writer and `resolveCacheRoot`. It asserts `.gitignore` is unchanged, all three lines are in `.git/info/exclude`, `git status --porcelain` is empty, and `git switch other` succeeds. The test fails when run writes `.gitignore` again. `appendMissingGitignoreLines/unit.test.ts` covers `exclude`: written once, a covered line skipped, nothing written outside a repo, shared `info/exclude` from a linked worktree. `lumpTranscriptFilePath/unit.test.ts` now asserts `info/exclude`, not `.gitignore`. `writeAuthoringTypes/unit.test.ts` passes `into: 'gitignore'`.
- Docs: `packages/apps/cli/DOCS/config/project.md` gained one sentence saying runtime commands add missing paths to `.git/info/exclude` and never edit a tracked file.
- Validation: `check-types`, `lint`, and the `@lumpcode/cli` suite (245 files, 2024 tests) pass.

## Gap

- The doc sentence in `DOCS/config/project.md` was not asked for. It was added because that page is the canonical section on what lumpcode ignores.
- The daemon has no call site of its own. It reaches these paths through the executor (transcripts, transpile cache) and through `run`/`lump-plan`, all of which now use `exclude`.
