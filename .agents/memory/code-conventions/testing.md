# Testing

### General rules
- Prefer integration tests with real fixtures over mocks; test behavior, not implementation; avoid unnecessary DI or TTY injection; augment existing tests when extending behavior.
- **No low-signal or redundant tests**:
  - Never assert an exported constant equals its own literal (`expect(CONST).toBe('...')`) or inspect internal constant lists when a behavioral assertion already proves the contract.
  - Every test must exercise the module under test — never write a standalone test that only calls a test-local stub or helper.
  - Test a helper's edge-case matrix once on the helper; callers that delegate to it need only 1–2 delegation checks, not a second copy of the matrix.
  - Do not copy-paste an existing test block just to add one assertion, or duplicate the same contract across multiple integration suites when one suite already owns it; augment the existing test in place (or leave a 1-line edit for `impl` when a live test would go red in `testImpl`).
- **Bug fixes**: check whether an existing test meant to catch the bug is badly designed and passing; add a test or fix that test so it fails on the bug, run it to observe the failure **before** editing production code, then fix the code and re-verify.
- **Removing features**: delete/adapt affected tests and assert exact keys/objects where needed — never write "absence tests" (`not.toHaveProperty(...)`) that cannot fail once deleted. Removal tickets should use `stages: [manualReq, impl]` or `[impl]`, never `testImpl`.
- **Unimplemented stages (`testImpl`)**: export throwing stubs (`not implemented`) so suites compile red and keep new cases skipped (`it.skip`) until `impl`; delete/invert invalidated live assertions in `testImpl` rather than leaving old contracts live. Backlog `testPlan.md` cites package-rooted paths.
- **Async & lock tests**: use `vi.waitFor` (not fixed `sleep`); assert `launches[0]` exists before comparing `launches[0]?.pid`. Worker E2E groups may use 6-field seconds cron (`* * * * * *` via `croner`).

### Git, globals, types & website
- **Temp repos & globals**: fixture `git init` only under `os.tmpdir()` (set local `user.name`/`email`; `getCodeBasePaths` requires a git repo). Pass temp `globalConfigFolderPath` / `projectRoot` so tests never touch `~/.lumpcode` or process `cwd`.
- **Presets**: fake CLIs on `PATH` verify args/cwd; new or changed presets also require a real CLI worktree smoke run (create file in worktree, recreate worktree at same path, verify resume via behavior not recall, test `deleteSession`).
- **Type tests (`*.types.test.ts`)**: CLI `tsconfig` excludes tests, so run Vitest even after type-only edits. Vitest typechecks inside `.skip` (so premature `@ts-expect-error` hits `TS2578`) and evaluates `expectTypeOf` arguments at runtime (wrap in uninvoked functions or non-null casts). For pending negative type assertions, use the in-memory `ts.createProgram` probe (`semanticErrors` in CLI `src/testing/` or recipes `src/kit/testing/`) or excluded `*.types.test.ts` until `impl`.
- **TS transpile tests**: assert `.lumpcode/.cache/transpile/` hits (`tsLumpFixtures.ts`) because Vitest on Node 22 natively imports temp `.ts` and aliases `esbuild` (`esbuildVitestShim.ts`).
- **Website tests (`npm run test -w=@lumpcode/website`)**: run after editing lump config fields, authoring exports, `DOCS/`, `lumpcode.com/docs/...` URLs, `install-prompt.md`, `site.ts`, `generateSeoFiles.ts`, or `.agents/skills/lumpcode/`.

### Suites & fixtures
- Require `npm run build` first in a fresh worktree for core/CLI bundle tests.
- Symlink `packages/apps/cli-meta` at `<scratch>/node_modules/lumpcode` when testing `planLumpFromJsConfig` / runtime `'lumpcode'` imports; type-only fixtures can use `import type`.
- Keep shared helpers (`processTreeTestHelpers.ts`, `runnableLumpConfigTs.ts`, `createWorkerCommandTestProject.ts`, `inProcessBranchInspection.ts`, `workerProcessFixture.cjs`, `withRepoLocalJson`). Under Vitest, strip Vitest env vars (`subprocessEnv`) for real internal-entry spawns.
- `setup` repos need at least one matching source file (`src/foo.ts`) so `resolveMatchSuffix` does not hang; resume-without-lump tests go in `commands/setup/testing/resume.unit.test.ts`.
- Large suites colocate under `<name>/testing/` (`general.unit.test.ts`, topic files, `testHelpers.ts`), excluded from package tsconfig emit.
