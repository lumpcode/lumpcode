# useTempDir

## Problem / repeated pattern

Many CLI unit tests give each test its own directory under `os.tmpdir()` and delete it afterward, and they all write the same three-part fixture by hand:

```typescript
let globalConfigFolderPath: string;

beforeEach(async () => {
  globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-locks-'));
});

afterEach(async () => {
  await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
});
```

The logic is identical at every site: make the directory before each test, remove it recursively with `force` after each test, and expose it through a mutable `let`. Only the prefix and the variable name change. Several files also import `node:os` for this alone.

Sites where `beforeEach` does **only** the `mkdtemp` (the whole fixture goes away):
- packages/apps/cli/src/utils/executionQueue/unit.test.ts:12
- packages/apps/cli/src/utils/groupCronState/unit.test.ts:98
- packages/apps/cli/src/utils/readLocalConfig/unit.test.ts:14
- packages/apps/cli/src/utils/readProjectJson/unit.test.ts:13
- packages/apps/cli/src/utils/readProjectLocalConfig/unit.test.ts:25
- packages/apps/cli/src/utils/readProjectLocalConfig/unit.test.ts:220
- packages/apps/cli/src/utils/readProjectLocalConfig/unit.test.ts:284
- packages/apps/cli/src/utils/readProjectLocalConfig/unit.test.ts:352
- packages/apps/cli/src/utils/runRefreshCommand/unit.test.ts:16
- packages/apps/cli/src/utils/workerLocks/unit.test.ts:34
- packages/apps/cli/src/utils/workerLog/unit.test.ts:14
- packages/apps/cli/src/utils/workerState/unit.test.ts:14
- packages/apps/cli/src/utils/workspaceFileLock/multiProcess.unit.test.ts:30
- packages/apps/cli/src/utils/workspacePathLock/unit.test.ts:14

Sites where `beforeEach` also seeds the directory (the `mkdtemp` line, the `let`, and the `afterEach` go away; the seeding stays in a `beforeEach`):
- packages/apps/cli/src/commands/lump-create/unit.test.ts:33
- packages/apps/cli/src/commands/lump-plan/followup.unit.test.ts:30 (two dirs: `projectRoot`, `globalConfigFolderPath`)
- packages/apps/cli/src/commands/lump-plan/unit.test.ts:28
- packages/apps/cli/src/commands/project-setup/unit.test.ts:14
- packages/apps/cli/src/commands/setup/testing/jsTsStubs.unit.test.ts:425
- packages/apps/cli/src/utils/discoverLoadableLumpNames/unit.test.ts:16
- packages/apps/cli/src/utils/fileQueue/unit.test.ts:21
- packages/apps/cli/src/utils/getProjectName/unit.test.ts:23
- packages/apps/cli/src/utils/makeGatedGitFns/unit.test.ts:23 (two dirs: `globalConfigFolderPath`, `projectRoot`)
- packages/apps/cli/src/utils/orchestratorStatus/unit.test.ts:13
- packages/apps/cli/src/utils/resolveAuthoringPackage/unit.test.ts:35
- packages/apps/cli/src/utils/runLumpFromJsConfig/withWorkspaceLockHooks.unit.test.ts:22 (two dirs)
- packages/apps/cli/src/utils/sessionRegistry/unit.test.ts:54
- packages/apps/cli/src/utils/writeAuthoringTypes/unit.test.ts:50
- packages/apps/cli/src/utils/writeAuthoringTypes/unit.test.ts:187

## Classification

Test helper. Every call site is a `*.test.ts` file, and the helper is shared across commands and utils.
Target file(s): `packages/apps/cli/src/testing/useTempDir.ts`, exported from `packages/apps/cli/src/testing/index.ts`. The name does not collide with anything in `utils/index.ts`, `testing/index.ts`, colocated `testing/` folders, or `todo/` / `completed/`.

## Fully typed definition

```typescript
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach } from 'vitest';

/**
 * Call inside a `describe`: each test gets a fresh `mkdtemp` directory under `os.tmpdir()`,
 * removed after the test. Hooks registered after this call can already read the directory.
 */
export function useTempDir(prefix: string): () => string {
  let dir: string | undefined;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  });
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = undefined;
  });
  return () => {
    if (dir === undefined) throw new Error(`useTempDir('${prefix}'): read outside a test`);
    return dir;
  };
}
```

`prefix` keeps the trailing `-` the sites already use (`'worker-locks-'`). The function returns a getter, not a string, because the path changes for every test. Vitest runs `beforeEach` hooks in registration order, so a seeding `beforeEach` declared after `useTempDir` can read the getter.

## Before -> after example

```typescript
// Before (utils/workerLocks/unit.test.ts)
describe('workerLocks', () => {
  let globalConfigFolderPath: string;
  const base = () => ({ globalConfigFolderPath, projectName });
  // ...
  beforeEach(async () => {
    globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-locks-'));
  });

  afterEach(async () => {
    await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
  });

// After
describe('workerLocks', () => {
  const globalConfigFolderPath = useTempDir('worker-locks-');
  const base = () => ({ globalConfigFolderPath: globalConfigFolderPath(), projectName });
```

```typescript
// Before (commands/lump-create/unit.test.ts), a site with seeding
let projectRoot: string;

beforeEach(async () => {
  projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-create-'));
  initLocalGitRepo({ cwd: projectRoot });
  await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(projectRoot, { recursive: true, force: true });
});

// After
const projectRoot = useTempDir('lump-create-');

beforeEach(async () => {
  initLocalGitRepo({ cwd: projectRoot() });
  await fs.mkdir(path.join(projectRoot(), '.lumpcode', 'lumps'), { recursive: true });
});
```

When a site holds two directories (makeGatedGitFns, lump-plan/followup, withWorkspaceLockHooks), call `useTempDir` once per directory.

## Affected call sites

Every site listed under "Problem" changes the same way: `let x: string;` + `mkdtemp` in `beforeEach` + `fs.rm` in `afterEach` → `const x = useTempDir('<same prefix>');`, and every read of `x` becomes `x()` (`{ x }` shorthand becomes `{ x: x() }`). In a file that runs `fs.mkdtemp` more than once, e.g. at lump-create/unit.test.ts:292, change only the listed `describe` blocks. Other `afterEach` hooks in the same file are out of scope. Remove any `os`, `afterEach`, or `beforeEach` import the change leaves unused. These files use `os` only for this fixture: executionQueue, groupCronState, readLocalConfig, readProjectJson, runRefreshCommand, workerLocks, workerLog, workerState, workspaceFileLock/multiProcess, discoverLoadableLumpNames, fileQueue, orchestratorStatus, resolveAuthoringPackage, and sessionRegistry.

## Estimated lines saved

- 14 mkdtemp-only sites × ~7 lines (`let`, 3-line `beforeEach`, 3-line `afterEach`, blank lines, minus 1 new line) ≈ 98
- 15 seeding sites × ~4.5 lines (`let`, `mkdtemp` line, 3-line `afterEach`) ≈ 67, minus the extra helper lines at the 3 two-directory sites
- ~14 `os` imports, plus some `afterEach` import specifiers
- minus ~22 lines for the new `testing/useTempDir.ts` and its barrel export

Net ≈ **150 lines removed**.

## Non-goals

- Temp dirs made inside a single test (`const cwd = await fs.mkdtemp(...)` in an `it`), `afterAll`-scoped dirs, and the `if (tmp) … tmp = undefined` variants that make the dir lazily inside tests (spawnBranchDiscovery, internalEntry). Leave them as they are.
- `createRemoteTestProject`, the e2e harness (`createE2eProject`, `workerHelpers`), and other fixtures that create git remotes. They have their own cleanup.
- Any change outside `packages/apps/cli`.
- No dedicated unit test for the helper. The refactored suites exercise it.

## Acceptance criteria
- [ ] `packages/apps/cli/src/testing/useTempDir.ts` exists with the definition above and is exported from `packages/apps/cli/src/testing/index.ts`
- [ ] All listed call sites refactored; no listed `describe` block still declares its own `mkdtemp` + `fs.rm` pair
- [ ] Imports left unused (`node:os`, `afterEach`, `beforeEach`) removed; `npm run lint` passes
- [ ] Meaningful net line reduction across call sites
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
