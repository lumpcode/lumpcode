# resolveCommandProjectName

## Problem / repeated pattern
Worker, session, and followup command handlers repeat the same preamble before they can address the project's worker folder:

```typescript
const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
if (!validationResult.success) return commandFailure(validationResult.data);
const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
if (!nameResult.success) return commandFailure(nameResult.data);
```

Each of these files also has a dedicated
`import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';`
line. Nothing else in the file uses that import, because `validateCurrentLumpProjectRoot` is not in `utils/index.ts`.

Sites (validate line / getProjectName line / import line):
- `packages/apps/cli/src/commands/cancel/main.ts:83` / `:85` / `:20`
- `packages/apps/cli/src/commands/followup-close/main.ts:128` / `:130` / `:13`
- `packages/apps/cli/src/commands/followup-list/main.ts:101` / `:103` / `:9`
- `packages/apps/cli/src/commands/session-delete/main.ts:48` / `:50` / `:15`
- `packages/apps/cli/src/commands/session-list/main.ts:71` / `:73` / `:8`
- `packages/apps/cli/src/commands/stop/main.ts:62` / `:64` / `:23`
- `packages/apps/cli/src/commands/transcript/main.ts:116` / `:118` / `:19`
- `packages/apps/cli/src/commands/worker-log/main.ts:59` / `:61` / `:9`
- `packages/apps/cli/src/commands/worker-status/main.ts:108` / `:112` / `:8` (`readProjectLocalConfig` sits in between)
- `packages/apps/cli/src/commands/start/main.ts:68` / `:74` / `:18` (`readProjectLocalConfig` sits in between)
- `packages/apps/cli/src/commands/restart/main.ts:65` / `:77` / `:20` (local config, dedicated-mode and `--maxParallelRun` checks sit in between)

Every site does the same thing: it fails when the cwd is not a Lumpcode project root, and otherwise reads the strict `project.json` name. Every site maps both failures through `commandFailure` in the same way.

## Classification
util: every call site is a production command handler.
Target file(s): `packages/apps/cli/src/utils/resolveCommandProjectName/{main.ts,index.ts,unit.test.ts}`, plus `export * from './resolveCommandProjectName';` in `packages/apps/cli/src/utils/index.ts`.

## Fully typed definition
```typescript
import type { Failure, Success } from '@lumpcode/core';

import type { ProjectName } from '../../types/TaggedIds';
import { getProjectName } from '../getProjectName';
import { validateCurrentLumpProjectRoot } from '../validateCurrentLumpProjectRoot';

/** Checks that `projectRoot` is a Lumpcode project root (`.lumpcode/` + git), then reads `projectName` from `project.json`. */
export async function resolveCommandProjectName(input: {
  projectRoot: string;
  localConfigFolderPath: string;
}): Promise<Success<ProjectName> | Failure<string>> {
  const validation = await validateCurrentLumpProjectRoot({ cwd: input.projectRoot });
  if (!validation.success) return validation;
  return getProjectName(input);
}
```

## Before -> after example
```typescript
// Before (commands/stop/main.ts)
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
// ...
const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
if (!validationResult.success) return commandFailure(validationResult.data);
const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
if (!nameResult.success) return commandFailure(nameResult.data);
const projectName = nameResult.data;

// After (`resolveCommandProjectName` replaces `getProjectName` in the `../../utils` import list)
const nameResult = await resolveCommandProjectName({ projectRoot, localConfigFolderPath });
if (!nameResult.success) return commandFailure(nameResult.data);
const projectName = nameResult.data;
```

## Affected call sites
- `commands/cancel/main.ts:L83`: remove the validate pair and the import at L20. Replace `getProjectName` with `resolveCommandProjectName`.
- `commands/followup-close/main.ts:L128`: same change. The import is at L13.
- `commands/followup-list/main.ts:L101`: same change. The import is at L9.
- `commands/session-delete/main.ts:L48`: same change. The import is at L15.
- `commands/session-list/main.ts:L71`: same change. The import is at L8.
- `commands/stop/main.ts:L62`: same change. The import is at L23.
- `commands/transcript/main.ts:L116`: same change. The import is at L19.
- `commands/worker-log/main.ts:L59`: same change. The import is at L9.
- `commands/worker-status/main.ts:L108`: call `resolveCommandProjectName` where the validate pair is now, before `readProjectLocalConfig`. Delete the old `getProjectName` pair at L112. The import is at L8.
- `commands/start/main.ts:L68`: call `resolveCommandProjectName` where the validate pair is now, before `readProjectLocalConfig`. Delete the old `getProjectName` pair at L74. The import is at L18.
- `commands/restart/main.ts:L65`: call `resolveCommandProjectName` where the validate pair is now. Delete the old pair at L77. Keep `const projectName = nameResult.data;` after the dedicated-mode and `--maxParallelRun` checks, or move it up with the call. The import is at L20.

`getProjectName` stays exported because other callers still use it. `validateCurrentLumpProjectRoot` stays as is because lump-create, clean, dashboard, lump-plan, lump-status, context-status and internalEntry still use it alone.

## Estimated lines saved
Each of the 11 commands loses 3 lines: the validate call, its check, and the import line. Converting the getProjectName pair costs nothing. That removes about 33 lines. The new non-test files add about 14 lines (main.ts about 12, index.ts 1, barrel line 1). Net saving: about 19 lines.

## Non-goals
- Do not change `validateCurrentLumpProjectRoot` or `getProjectName`, and do not merge them.
- Do not touch commands that validate without reading the name (lump-create, clean, dashboard, lump-plan, lump-status, context-status) or `internalEntry`.
- Do not fold `readProjectLocalConfig` or `createCliLogger` into the helper.
- Change only packages/apps/cli.

## Acceptance criteria
- [ ] `packages/apps/cli/src/utils/resolveCommandProjectName/{main.ts,index.ts}` exist and are exported from `utils/index.ts`
- [ ] All 11 listed commands call `resolveCommandProjectName` and no longer import `validateCurrentLumpProjectRoot`
- [ ] The listed commands drop about 33 lines in total (net saving about 19 lines)
- [ ] `utils/resolveCommandProjectName/unit.test.ts` uses real temp fixtures (`createTempTestDirs`, `initLocalGitRepo`) and covers three cases: a missing `.lumpcode` fails with the root-validation message; a valid root with a missing or invalid `project.json` fails with the `getProjectName` message; a valid root with a valid `project.json` returns the name
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
