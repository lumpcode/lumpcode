# useSetupCommandProject

## Problem / repeated pattern
The `setup` command's three test files each build the same project fixture by hand. Every copy runs these steps in order:

1. `createTempTestDirs({ prefix, global: false, mkdirLocalConfig: false })`, then `initBareRemoteAndCheckout`.
2. Seeds `README.md` (and `src/index.ts` in two of the three).
3. Writes a fake `grok` executable into `<projectRoot>/.setup-bins` and points `process.env.PATH` at it.
4. `vi.spyOn(planLumpFromJsConfig).mockResolvedValue(core.success({ lumpName: 'myFirstLump', valid: true, … contexts: [<ctx>], todoContextNames: [<ctx>] }))`.
5. `vi.spyOn(runLumpFromLumpName).mockResolvedValue(core.success({ skipped: false, result: { branchName: 'lump/myFirstLump/<ctx>', contextNames: [<ctx>] } }))`.
6. `globalConfigFolderPath = await fs.mkdtemp(path.join(path.dirname(projectRoot), '<prefix>global-'))`.
7. `vi.spyOn(installRunAbortHandlers).mockReturnValue(() => {})`.
8. Wraps `core.execAsync` so `npx skills add` and the `npm install @lumpcode/…` of the authoring packages succeed without running, and every other command runs for real.
9. `afterEach`: restores `PATH`, calls `vi.restoreAllMocks()` and `killWorkerFixtures`, removes the global folder, and runs `removeTempTestDirs`.

Sites:
- `packages/apps/cli/src/commands/setup/testing/general.unit.test.ts:154-204`: `let` declarations, beforeEach and afterEach. Its helpers `pushedFirstRun` (L38-59), `isolatedPath` (L65-78), `writeFakeBin` (L80-87) and `planOk(projectRoot, contexts)` (L120-135) also live in this file.
- `packages/apps/cli/src/commands/setup/testing/jsTsStubs.unit.test.ts:130-190`: `let` declarations, beforeEach and afterEach. It has its own copies of `isolatedPath` (L65-78), `writeFakeBin` (L80-87) and a README-only `planOk(projectRoot)` (L89-103). Its `execAsync` wrapper adds an `npmInstallOk` switch that makes the authoring install fail.
- `packages/apps/cli/src/commands/setup/testing/resume.unit.test.ts:44-133`: `let` declarations, beforeEach and afterEach. It inlines the fake `grok` bin (L64-72), the plan success (L77-89) and a pushed `RunIndependentLumpExecutionFn` mock for context `KEEP` (L96-115), which is the same shape as `general`'s `pushedFirstRun`.

All three copies are the same logic with different parameters: the temp-dir prefix, the context name (`README` or `KEEP`), the seeded files, and whether the authoring install fails.

## Classification
Test helper (single owner): every call site is a `commands/setup/testing/*.unit.test.ts` file.
Target file(s): `packages/apps/cli/src/commands/setup/testing/useSetupCommandProject.ts`. It is colocated with its only owner, so no barrel export is needed. Neither `testing/index.ts`, `utils/index.ts`, nor `todo/` or `completed/` has anything with this name.

## Fully typed definition
```typescript
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSync } from 'node:child_process';

import * as core from '@lumpcode/core';
import { afterEach, beforeEach, type Mock, type MockInstance, vi } from 'vitest';

import { killWorkerFixtures } from '../../../testing/workerProcessFixture';
import { createTempTestDirs, initBareRemoteAndCheckout, removeTempTestDirs } from '../../../utils';
import * as installRunAbortHandlersModule from '../../../utils/installRunAbortHandlers';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import type { RunIndependentLumpExecutionFn } from '../../../utils/runIndependentLumpExecution';
import * as runLumpFromLumpNameModule from '../../../utils/runLumpFromLumpName';

type SetupContext = { name: string; variables: Record<string, string> };
type PlanResult = Awaited<ReturnType<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>>;

export type SetupCommandProject = {
  projectRoot: () => string;
  remoteDir: () => string;
  globalConfigFolderPath: () => string;
  /** `<projectRoot>/.setup-bins`, the only extra dir on PATH (with node and git). */
  binDir: () => string;
  planSpy: () => MockInstance<typeof planLumpFromJsConfigModule.planLumpFromJsConfig>;
  runSpy: () => MockInstance<typeof runLumpFromLumpNameModule.runLumpFromLumpName>;
  execAsyncSpy: () => MockInstance<typeof core.execAsync>;
  /** A fresh `pushedFirstRun(context.name)` per test, for `runIndependentLumpExecution`. */
  independentRunner: () => Mock<RunIndependentLumpExecutionFn>;
  /** false: the authoring-package `npm install @lumpcode/…` fails for the rest of the test (reset to true per test). */
  setAuthoringInstallOk: (ok: boolean) => void;
};

/** Writes an executable no-op `<name>` (`<name>.cmd` on Windows) into `binDir`. */
export async function writeFakeBin(binDir: string, name: string): Promise<void>;

/** The `planLumpFromJsConfig` success for `myFirstLump` on `main` with these contexts. */
export function planOk(projectRoot: string, contexts: SetupContext[]): PlanResult;

/** A `RunIndependentLumpExecutionFn` mock resolving a pushed `myFirstLump` run of one context. */
export function pushedFirstRun(contextName?: string /* default 'README' */): Mock<RunIndependentLumpExecutionFn>;

/**
 * Call inside a `describe`. Each test gets the following:
 * - a temp project with a bare remote (`initBareRemoteAndCheckout`) and the given seed files;
 * - a fake `grok` bin on an isolated PATH (bin dir, node, git);
 * - the plan, run and abort-handler spies;
 * - a sibling global config folder;
 * - `execAsync` stubbed for `npx skills add` and the authoring `npm install @lumpcode/…`.
 * All of it is undone after the test. Hooks registered after this call can read the getters.
 * Their `afterEach` runs before this cleanup (stack order).
 */
export function useSetupCommandProject(input: {
  /** e.g. 'lump-setup-'. The global folder uses `${prefix}global-`. */
  prefix: string;
  /** The single planned/run context. Default `{ name: 'README', variables: { FILE: 'README.md' } }`. */
  context?: SetupContext;
  /** Relative path → content written after checkout. Default `{ 'README.md': '# hi\n' }`. */
  files?: Record<string, string>;
}): SetupCommandProject;
```

`isolatedPath(binDir)` becomes a private function in this file. The getters throw `useSetupCommandProject('<prefix>'): read outside a test` when called outside a test, as `useTempDir` does.

## Before -> after example
```typescript
// Before (resume.unit.test.ts, abridged: about 90 lines)
describe('setup resume and dedicated worker', () => {
  let projectRoot: string;
  let remoteDir: string;
  let runSpy: MockInstance<typeof runLumpFromLumpNameModule.runLumpFromLumpName>;
  let independentRunner: Mock<RunIndependentLumpExecutionFn>;
  let globalConfigFolderPath: string;
  beforeEach(async () => {
    ({ projectRoot, remoteDir } = await createTempTestDirs({ prefix: 'lump-setup-resume-', global: false, mkdirLocalConfig: false }));
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    await fs.writeFile(path.join(projectRoot, 'README.md'), '# hi\n');
    // … src/index.ts, grok bin + PATH, plan spy, run spy, independent runner,
    //   mkdtemp global, abort-handler spy, execAsync wrapper …
    pauses = 0; selects.length = 0; confirms.length = 0; inputs.length = 0;
  });
  afterEach(async () => {
    process.env.PATH = ORIGINAL_PATH;
    vi.restoreAllMocks();
    await killWorkerFixtures(globalConfigFolderPath);
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    await removeTempTestDirs({ projectRoot, remoteDir });
  });

// After
describe('setup resume and dedicated worker', () => {
  const { projectRoot, globalConfigFolderPath, runSpy, independentRunner } = useSetupCommandProject({
    prefix: 'lump-setup-resume-',
    context: { name: 'KEEP', variables: { FILE: 'KEEP.md' } },
    files: { 'README.md': '# hi\n', 'src/index.ts': 'export {};\n' },
  });
  beforeEach(() => {
    pauses = 0; selects.length = 0; confirms.length = 0; inputs.length = 0;
  });
  // uses become projectRoot(), runSpy(), independentRunner(), …
```

## Affected call sites
- `commands/setup/testing/general.unit.test.ts:154-204`: the `let`s and both hooks become `useSetupCommandProject({ prefix: 'lump-setup-', files: { 'README.md': …, 'src/index.ts': … } })`. Variable reads become getter calls (`projectRoot()`, `binDir()`, `planSpy()`, `runSpy()`, `globalConfigFolderPath()`).
- `commands/setup/testing/general.unit.test.ts:38-59, 65-87, 120-135`: delete the local `pushedFirstRun`, `isolatedPath`, `writeFakeBin` and `planOk`, and import them from `./useSetupCommandProject`. The module-level `makeHandler` and the tests at L413 and L470 keep calling `pushedFirstRun()`.
- `commands/setup/testing/jsTsStubs.unit.test.ts:130-190`: becomes `useSetupCommandProject({ prefix: 'lump-setup-js-ts-' })`. `npmInstallOk = false` becomes `setAuthoringInstallOk(false)`, and `execAsyncSpy.mock.calls` becomes `execAsyncSpy().mock.calls`. Its "no worker left" check stays in its own `afterEach`, registered after the hook call, and still reads `workerSnapshot(globalConfigFolderPath())` before the fixture's cleanup.
- `commands/setup/testing/jsTsStubs.unit.test.ts:65-103`: delete the local `isolatedPath`, `writeFakeBin` and `planOk`. Use `planOk(projectRoot(), [README_CONTEXT])` where needed.
- `commands/setup/testing/resume.unit.test.ts:44-133`: becomes the call in the After example. The prompt-recording resets stay in a small `beforeEach`. `independentRunner.mockResolvedValue(…)` at L284 becomes `independentRunner().mockResolvedValue(…)`, and the inline grok bin, plan, run and runner mocks are removed. PATH changes from "bin dir + inherited PATH" to the isolated PATH (bin dir, node, git), which matches the other two files.
- Remove the `ORIGINAL_PATH` constants and any imports these files no longer use.

## Estimated lines saved
About 290 lines removed across the three files:
- general: about 115 (hooks, `let`s and the four helpers);
- jsTsStubs: about 95;
- resume: about 85.

About 25 lines are added back at the call sites. The new helper file is about 120 lines. Net saving: about 145 lines, and the three fixtures can no longer drift apart (`isolatedPath` vs. inherited PATH, `npm install` matching, plan shape).

## Non-goals
- The `defaultPrompter`/`formatPrompter` prompter builders stay in their test files: the copies differ on purpose (`general` refuses the authoring install).
- `writeToolShims`/`resolveOnPath` (general only) and the `setup contextsStubSource` describe in jsTsStubs (L420+), which uses `useTempDir`, stay as they are.
- No change to `commands/setup/main.ts` or any production code. Only `packages/apps/cli` is touched.

## Acceptance criteria
- [ ] `packages/apps/cli/src/commands/setup/testing/useSetupCommandProject.ts` exists, exporting `useSetupCommandProject`, `writeFakeBin`, `planOk` and `pushedFirstRun` as typed above (single-owner test helper, no barrel export)
- [ ] `general`, `jsTsStubs` and `resume` `.unit.test.ts` use the hook. None of them keeps its own beforeEach/afterEach project setup, or a local `isolatedPath`/`writeFakeBin`/`planOk`/pushed-run mock
- [ ] Every existing test in the three files still passes with unchanged assertions
- [ ] Meaningful net line reduction across the three files (about 145 lines)
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; `npm run lint` passes; only packages/apps/cli touched
