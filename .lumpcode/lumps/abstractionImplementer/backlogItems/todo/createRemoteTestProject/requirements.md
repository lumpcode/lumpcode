# createRemoteTestProject

## Problem / repeated pattern
Command and util tests that need a real `origin` all build the same fixture in `beforeEach` (or
inline in an `it`):

1. `createTempTestDirs({ prefix })` (project root, bare remote dir, global dir, `.lumpcode/`)
2. `initBareRemoteAndCheckout(...)` (the util with object args, or the `testing/` positional
   variant, which also appends `.lumpcode/local.json` to `.gitignore`)
3. sometimes `fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true })`
4. `writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName } })`
5. sometimes `writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode, primaryBranch } })`
   or `writeLocalJson(...)`

Each copy spends 4 to 19 lines on it. The logic is identical: the initial commit is
`--allow-empty`, so the order of the JSON writes and the git init does not change what is
committed. The JSON files stay uncommitted at every site.

Sites (file:line of the first statement):
- `src/utils/runLumpFromLumpName/unit.test.ts:29` (createTempTestDirs, local.json shared, project.json, initBare)
- `src/utils/runLumpFromJsConfig/unit.test.ts:35` (same)
- `src/utils/runLumpFromJsConfig/followupSharedMode.unit.test.ts:29` (same)
- `src/utils/runLumpFromLumpName/workflow.integration.test.ts:17` and `:95` (same, inline in `it`, try/finally)
- `src/utils/resolveEffectiveDiscoveryBranch/unit.test.ts:24` (global: false, lumps dir, README, positional initBare, project.json)
- `src/commands/lump-status/unit.test.ts:25` (project.json + local.json shared) and `:196` (lumps dir + project.json)
- `src/commands/context-status/unit.test.ts:18` (project.json + local.json shared)
- `src/commands/clean/unit.test.ts:23` (project.json + local.json dedicated, via Promise.all)
- `src/commands/lump-plan/unit.test.ts:229` (lumps dir, positional initBare, project.json)
- `src/commands/start/unit.test.ts:22` (lumps dir, README, project.json)
- `src/commands/run/unit.test.ts:42`, `:216`, `:351`, `:505` (positional initBare, lumps dir, project.json, writeLocalJson at 42 and 351)
- `src/utils/planLumpFromJsConfig/unit.test.ts:43` (raw mkdtemp pair + local.json dedicated + project.json + initBare; its global dir comes from `seedGlobalConfigFixture`, so only the dirs, JSON and git steps move)

## Classification
test helper. Every call site is a `*.test.ts` file, and it is shared across `commands/` and `utils/`.
Target file(s): `packages/apps/cli/src/testing/createRemoteTestProject.ts`, exported from
`packages/apps/cli/src/testing/index.ts` (`createRemoteTestProject`, `type RemoteTestProject`).
The name is checked: no match in `utils/index.ts`, `testing/index.ts`, any colocated `testing/`,
or the backlog `todo/` and `completed/` folders.

## Fully typed definition
```typescript
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { LocalConfig } from '../types/LocalConfig';
import { appendMissingGitignoreLines } from '../utils/appendMissingGitignoreLines';
import { createTempTestDirs } from '../utils/createTempTestDirs';
import { initBareRemoteAndCheckout } from '../utils/initBareRemoteAndCheckout';
import { LOCAL_CONFIG_FILE_NAME } from '../utils/readLocalConfig';
import { writeJsonFile } from '../utils/writeJsonFile';
import { writeProjectJson } from './multiBranchFixtures';

export type RemoteTestProject = {
  projectRoot: string;
  remoteDir: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  projectName: string;
};

/**
 * Temp project under `os.tmpdir()` with a bare `origin` (empty initial commit pushed to `main`)
 * and uncommitted `.lumpcode/project.json`. Pass `local` to also write `local.json`. Remove the
 * project with `removeTempTestDirs(project)`.
 */
export async function createRemoteTestProject(input: {
  /** mkdtemp prefix, trailing `-` included. */
  prefix: string;
  projectName: string;
  /** Written as `.lumpcode/local.json` when set. */
  local?: Partial<LocalConfig> & Pick<LocalConfig, 'mode'>;
  /** Also create `.lumpcode/lumps/`. Default false. */
  lumpsDir?: boolean;
  /** Append `.lumpcode/local.json` to `.gitignore` (what the `testing/` initBareRemoteAndCheckout and writeLocalJson do). Default false. */
  ignoreLocalJson?: boolean;
}): Promise<RemoteTestProject> {
  const { prefix, projectName, local, lumpsDir = false, ignoreLocalJson = false } = input;
  const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = await createTempTestDirs({ prefix });
  initBareRemoteAndCheckout({ projectRoot, remoteDir });
  if (ignoreLocalJson) await appendMissingGitignoreLines({ projectRoot, lines: ['.lumpcode/local.json'] });
  if (lumpsDir) await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
  await writeProjectJson(localConfigFolderPath, { projectName });
  if (local) await writeJsonFile({ filePath: path.join(localConfigFolderPath, LOCAL_CONFIG_FILE_NAME), data: local });
  return { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath, projectName };
}
```

The global dir is always created, including at sites that pass `global: false` today. It is
an extra empty temp dir, and `removeTempTestDirs(project)` removes it along with the others.

## Before -> after example
```typescript
// Before (src/commands/context-status/unit.test.ts:18)
({ projectRoot, remoteDir: bareDir, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-context-status-', global: false }));
initBareRemoteAndCheckout({ projectRoot, remoteDir: bareDir });
await writeJsonFile({
  filePath: path.join(localConfigFolderPath, 'project.json'),
  data: { projectName: 'context-status-test' },
});
await writeJsonFile({
  filePath: path.join(localConfigFolderPath, 'local.json'),
  data: { mode: 'shared', primaryBranch: 'main' },
});

// After
({ projectRoot, remoteDir: bareDir, localConfigFolderPath } = await createRemoteTestProject({
  prefix: 'lump-context-status-',
  projectName: 'context-status-test',
  local: { mode: 'shared', primaryBranch: 'main' },
}));
```

## Affected call sites
- `src/utils/runLumpFromLumpName/unit.test.ts:29` — 4 statements → one call with `local: { mode: 'shared', primaryBranch: 'main' }`
- `src/utils/runLumpFromJsConfig/unit.test.ts:35` — same (keep the shared-mode comment)
- `src/utils/runLumpFromJsConfig/followupSharedMode.unit.test.ts:29` — same
- `src/utils/runLumpFromLumpName/workflow.integration.test.ts:17`, `:95` — dirs + two multi-line writeJsonFile → one call; `dirs` stays the try/finally handle
- `src/utils/resolveEffectiveDiscoveryBranch/unit.test.ts:24` — one call with `lumpsDir: true, ignoreLocalJson: true`; the README write stays
- `src/commands/lump-status/unit.test.ts:25` — one call with shared `local`; `:196` — one call with `lumpsDir: true`
- `src/commands/context-status/unit.test.ts:18` — see example
- `src/commands/clean/unit.test.ts:23` — dirs aliasing + Promise.all of two writes → one call with dedicated `local`
- `src/commands/lump-plan/unit.test.ts:229` — one call with `lumpsDir: true, ignoreLocalJson: true`; the homedir global mkdir stays
- `src/commands/start/unit.test.ts:22` — one call with `lumpsDir: true`; the README write stays
- `src/commands/run/unit.test.ts:42`, `:216`, `:351`, `:505` — one call each with `ignoreLocalJson: true` (plus `lumpsDir: true` at 42, 216, 351); the `writeLocalJson` calls at 42 and 351 fold into `local`
- `src/utils/planLumpFromJsConfig/unit.test.ts:43` — the mkdtemp pair, local.json, project.json and initBare → one call with dedicated `local`; `globalConfigFolderPath` stays `seedGlobalConfigFixture()`, and afterEach also removes the helper's global dir

Imports that become unused (`createTempTestDirs`, `initBareRemoteAndCheckout`, `writeJsonFile`,
`writeLocalJson`, `os`) are removed at each site.

## Estimated lines saved
About 105 lines removed across the 19 sites (roughly 3 to 16 each), minus about 40 lines for
the new helper file and 1 barrel line: **about 65 net lines**.

## Non-goals
- No change to `createTempTestDirs`, `initBareRemoteAndCheckout`, `writeLocalJson`,
  `writeProjectJson`, `createExecutorProject` or `createWorkerCommandTestProject`.
- Committing project.json or lump configs to the remote stays with `createExecutorProject`.
- Test suites that need no remote, or that clone a second checkout (`refreshRemoteTrackingRefs`,
  `copyEnvFiles`, `claimExecutionWorktreePath`), are not migrated.
- Tests keep their `let` variables. Renaming them to one `project` object is out of scope.
- packages/apps/cli only.

## Acceptance criteria
- [ ] `src/testing/createRemoteTestProject.ts` exists and is exported from `src/testing/index.ts`
- [ ] All listed call sites refactored, behavior unchanged (same files committed, same uncommitted JSON)
- [ ] Meaningful net line reduction across call sites
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
