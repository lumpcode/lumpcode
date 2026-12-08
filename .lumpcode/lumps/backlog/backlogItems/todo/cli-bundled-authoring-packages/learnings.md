# Learnings

## Expected

`desc.yml` (stages `manualReq`, `testImpl`, `impl`; depends on `drop-sea-binaries`) and `requirements.md`. This item has no `testPlan.md` or `expect.yml`, and the testImpl prompt said not to write a `testPlan.md`. The testImpl stage had to add skipped tests for every row of the requirements' Testing strategy:

- `resolveAuthoringPackage` unit tests: the project copy wins, the `LUMPCODE_LIBRARY_DIR` fallback, the install message when the variable is unset, subpaths, the version read, and rejection of non-covered specifiers.
- `cli-meta` unit tests: `cli-utils` and `recipes` export names are disjoint, the root entry exposes `defineConfig` and `retryUntilGreen`, and the bin sets `LUMPCODE_LIBRARY_DIR` but keeps an existing value.
- `@lumpcode/cli` package check: no `@lumpcode/*` dependency other than `core`, and no source file imports `cli-utils`, `recipes` or `cli-types`.
- `writeAuthoringTypes` tests: the folder is written, rewritten on a version change, and left alone on the same version; the tsconfig is written only when missing.
- Transpile integration tests: the library copy is used with no `node_modules`, the project copy is used when present, and the cache is invalidated when the CLI version or `LUMPCODE_LIBRARY_DIR` changes.
- `lump-plan` tests: the `authoring:` lines, the mismatch warning, and the `--json` field.
- `setup` tests: the install question is gone, the tsconfig and `.types` are written, and the old install-prompt assertions are removed.
- A cli-types check that the typings have no `zod` import, plus a new E2E scenario.

## Landed

The marker commit does not exist yet; this describes the working tree. Every new suite is `describe.skip`.

New stubs that throw `not implemented`, exported from `utils/index.ts`. Their types are what the tests import:

- `packages/apps/cli/src/utils/resolveAuthoringPackage/{main,index}.ts`: `AUTHORING_PACKAGES`, `AuthoringPackageSource`, and `resolveAuthoringPackage`, which is synchronous and returns a Success/Failure result.
- `packages/apps/cli/src/utils/writeAuthoringTypes/{main,index}.ts`: async `writeAuthoringTypes` and `ensureLumpcodeTsconfig`.

Shared fixture: `packages/apps/cli/src/testing/authoringLibraryFixtures.ts`. It builds a fake installed `lumpcode` folder (re-export entry plus the four scoped packages under its `node_modules`, each with a unique `<pkg>Marker` export) and fake project installs. It also provides `withLumpcodeLibraryDir`, `CLI_VERSION` (from the CLI `package.json`) and `isRealPathInside`.

New skipped suites:

- `utils/resolveAuthoringPackage/unit.test.ts` (RA1–RA11)
- `utils/transpileTypeScriptToCachedMjs/authoringPackages.unit.test.ts` (TA1–TA11): library copy by absolute path and still external; `lumpcode` root import; covered imports in relative helpers; subpath import; project copy kept bare; non-covered imports stay bare; install message; cache reused, or rebuilt when the library dir changes, a project copy appears, or the CLI version recorded in `meta.json` changes.
- `utils/writeAuthoringTypes/unit.test.ts` (WT1–WT7, TC1–TC6)
- `commands/run/unit.test.ts`: skipped block RT1, `run` rewrites a stale `.lumpcode/.types/`.
- `commands/lump-plan/authoringPackages.unit.test.ts` (LA1–LA8)
- `src/packageBoundaries.unit.test.ts` (PB1, PB2, and CT1 for the cli-types `zod` check)
- `src/types/ResolvedProjectLocalConfig.types.test.ts`: the type equals `z.infer` of the schema.
- `src/e2e/authoring-packages-scenarios.test.ts` (AP1–AP5)
- `packages/apps/cli-meta/unit.test.ts` (M1–M6)
- `scripts/set-npm-versions.unit.test.mjs`: exact internal versions, run on a temp copy of the scripts and package files.

Added skipped blocks in existing files:

- `utils/scaffoldLumpcodeProject/unit.test.ts`: the `/.types/` line in `.lumpcode/.gitignore`.
- `commands/lump-create/unit.test.ts` (LC1–LC4): the stub imports from `lumpcode`; tsconfig, `.types`, and a `lump-plan` pass with no `package.json`.
- `commands/setup/testing/jsTsStubs.unit.test.ts`: no install question, no package manager, no `package.json`; the stub imports from `lumpcode`; tsconfig and `.types` are written.

Old-contract live assertions removed, so the live suites keep passing on today's code and stay true after impl:

- `jsTsStubs`: the install confirm, `npm install` and `package.json` assertions and the `@lumpcode/cli-utils` import assertion are gone from the `it.each` stub test (now named without "installs authoring packages"). The "warns and continues when authoring-pkg npm install fails" test is deleted.
- `lump-create`: the `@lumpcode/cli-utils` import assertion is removed from the default stub test.

Wiring: `packages/apps/cli-meta/package.json` gains `"test": "vitest run"`, and `.github/workflows/build-cli.yml` gains a "Unit tests (lumpcode)" step.

## Gap

- No test for the daemon writing the version warning to its log once per lump per start. The `run` warning is covered only by E2E AP3.
- The E2E runs the workspace `packages/apps/cli-meta/bin/lumpcode.js` (override: `LUMPCODE_E2E_META_ENTRY`), not an `npm pack` plus a global install of the packed packages. A packed install would need the registry for third-party dependencies.
- The non-covered "Install <package> in the project" message is asserted only in E2E (AP4). Under Vitest, importing a missing bare package does not reliably raise Node's `ERR_MODULE_NOT_FOUND`.
- Not run in this session: the build, tsc and Vitest commands all needed approval that was not available. The new files are unverified, including that the skipped suites load and that the edited live suites still pass.

## Adjustments

- Choices that fix the contract for the impl stage:
  - Tests observe the transpile result through the output file (bare specifier versus the library's absolute path) and esbuild call counts. They do not use a new return shape, so the impl can choose how the transpile exposes its `AuthoringPackageSource` list.
  - The CLI-version cache test (TA11) expects `meta.json` to contain the CLI version as a JSON string, and expects a rebuild when that value differs.
  - Narrowed on 2026-12-08: only `lumpcode` falls back to `LUMPCODE_LIBRARY_DIR`. A `@lumpcode/*` import with no project copy fails with `Cannot import <specifier>: import from lumpcode instead, or add <package> to the project.`, even when the variable is set (RA4, RA7, RA9, TA1, LA8, AP5). The fixture exports both messages.
  - `.lumpcode/tsconfig.json` `paths` is exactly `{ lumpcode: ['../node_modules/lumpcode', './.types/lumpcode'] }`; `@lumpcode/*` get no entry.
  - `.lumpcode/.types/` contains only `.version`, `package.json` files and `.d.ts` files: `lumpcode/` and, nested, `lumpcode/node_modules/@lumpcode/<pkg>/`, so `lumpcode`'s re-exports resolve and a lump's own `@lumpcode/*` import does not (AP5 checks `tsc` flags it).
  - E2E AP2 asserts no TS2307 on `lumpcode` / `@lumpcode/*` and no type error in lump files. It does not require a clean `tsc` over the copied `.d.ts` files.
- The `cli-meta` package had no test runner, so this stage added its `test` script and the CI step.
