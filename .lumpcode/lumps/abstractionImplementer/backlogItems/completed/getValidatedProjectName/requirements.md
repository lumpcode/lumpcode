# getValidatedProjectName

## Problem / repeated pattern
Worker, session, followup, clean, and dashboard command handlers repeat the same preamble before they can address the project's worker folder:

```typescript
const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
if (!validationResult.success) return commandFailure(validationResult.data);
const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
if (!nameResult.success) return commandFailure(nameResult.data);
```

Each of these files also has its own
`import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';`
line. The file uses that import only here, because `validateCurrentLumpProjectRoot` is not in `utils/index.ts`.

The validator's name is also misleading. It checks that the cwd is a Lumpcode project root: a `.lumpcode/` directory plus a git checkout. It does not check anything about a specific lump.

Sites (validate line / getProjectName line / import line):
- `packages/apps/cli/src/commands/cancel/main.ts:83` / `:85` / `:20`
- `packages/apps/cli/src/commands/clean/main.ts:265` / `:278` / `:33` (`--contextName` check and `readProjectLocalConfig` sit in between; uses a local `localConfigDir`)
- `packages/apps/cli/src/commands/dashboard/main.ts:79` / `:89` / `:9` (`readProjectLocalConfig` and the dedicated-mode check sit in between)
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

Every site does the same two things. It fails when the cwd is not a Lumpcode project root. Otherwise it reads the strict `project.json` name. Every site maps both failures through `commandFailure` in the same way.

The remaining `validateCurrentLumpProjectRoot` callers (lump-create, lump-plan, lump-status, context-status, and both `internalEntry` entries) validate without reading the name. Each continues with a different step: `readProjectLocalConfig`, `writeAuthoringTypes`, lump-name checks, or starting a process.

## Classification
util: every call site is a production command handler.
Target file(s):
- New: `packages/apps/cli/src/utils/getValidatedProjectName/{main.ts,index.ts,unit.test.ts}`, plus `export * from './getValidatedProjectName';` in `packages/apps/cli/src/utils/index.ts`.
- Rename: `packages/apps/cli/src/utils/validateCurrentLumpProjectRoot/` becomes `packages/apps/cli/src/utils/validateLumpcodeProjectRoot/`, and the function becomes `validateLumpcodeProjectRoot`. Its behavior and messages stay the same.

## Naming
- `validateLumpcodeProjectRoot`: it validates the Lumpcode project setup, not a lump. "Root" stays because the check requires `.lumpcode/` at the cwd itself.
- `getValidatedProjectName`: it extends `getProjectName`, and "Validated" says that the project root check runs first.

## Rejected alternative: `withValidProject(() => ...)`
A wrapper that takes a callback (`withValidProject({ projectRoot }, () => getProjectName(...))`) adds nothing over an early return for the six validate-only callers. Each of them just continues with its next step, so the callback would wrap the rest of the handler. For the thirteen name callers, it saves no lines over `getValidatedProjectName`, and it adds a nesting level and a generic type parameter. The 13 + 6 sites share only one composition: validate, then read the name. A named function covers it.

## Fully typed definition
```typescript
import type { Failure, Success } from '@lumpcode/core';

import type { ProjectName } from '../../types/TaggedIds';
import { getProjectName } from '../getProjectName';
import { validateLumpcodeProjectRoot } from '../validateLumpcodeProjectRoot';

/** Checks that `projectRoot` is a Lumpcode project root (`.lumpcode/` + git), then reads `projectName` from `project.json`. */
export async function getValidatedProjectName(input: {
  projectRoot: string;
  localConfigFolderPath: string;
}): Promise<Success<ProjectName> | Failure<string>> {
  const validation = await validateLumpcodeProjectRoot({ cwd: input.projectRoot });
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

// After (`getValidatedProjectName` replaces `getProjectName` in the `../../utils` import list)
const nameResult = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
if (!nameResult.success) return commandFailure(nameResult.data);
const projectName = nameResult.data;
```

## Affected call sites
- `commands/cancel/main.ts:L83`: remove the validate pair and the import at L20. Replace `getProjectName` with `getValidatedProjectName`.
- `commands/followup-close/main.ts:L128`: same change. The import is at L13.
- `commands/followup-list/main.ts:L101`: same change. The import is at L9.
- `commands/session-delete/main.ts:L48`: same change. The import is at L15.
- `commands/session-list/main.ts:L71`: same change. The import is at L8.
- `commands/stop/main.ts:L62`: same change. The import is at L23.
- `commands/transcript/main.ts:L116`: same change. The import is at L19.
- `commands/worker-log/main.ts:L59`: same change. The import is at L9.
- `commands/worker-status/main.ts:L108`: call `getValidatedProjectName` in place of the validate pair, before `readProjectLocalConfig`. Delete the old `getProjectName` pair at L112. The import is at L8.
- `commands/start/main.ts:L68`: call `getValidatedProjectName` in place of the validate pair, before `readProjectLocalConfig`. Delete the old `getProjectName` pair at L74. The import is at L18.
- `commands/restart/main.ts:L65`: call `getValidatedProjectName` in place of the validate pair. Delete the old pair at L77. Keep `const projectName = nameResult.data;` after the dedicated-mode and `--maxParallelRun` checks, or move it up with the call. The import is at L20.
- `commands/dashboard/main.ts:L79`: call `getValidatedProjectName` in place of the validate pair. Delete the old pair at L89. The import is at L9.
- `commands/clean/main.ts:L265`: call `getValidatedProjectName` in place of the validate pair, with `localConfigFolderPath: localConfigFolderPath({ projectRoot })`. Hoist `localConfigDir` above the call to do this. Delete the old pair at L278. The import is at L33.
- Rename only (still validate-only): `commands/lump-create/main.ts`, `commands/lump-plan/main.ts`, `commands/lump-status/main.ts`, `commands/context-status/main.ts`, `utils/internalEntry/main.ts` (two calls), `utils/validateLumpcodeProjectRoot/unit.test.ts`, and the mention in `.agents/memory/domain/project-config.md`.

In clean, dashboard, restart, start and worker-status, the name is now read before `readProjectLocalConfig` and the mode checks. This changes which error appears first only when several of them fail at once. Update any test that asserts that order.

`getProjectName` stays exported, because `setup/firstRun`, `runLumpFromJsConfig` and the root `main.ts` still use it without validating.

## Estimated lines saved
Each of the 13 commands loses about 3 lines: the validate call, its check, and the import line. Converting the getProjectName pair costs nothing. That removes about 39 lines. The new non-test files add about 14 lines (main.ts about 12, index.ts 1, barrel line 1). Net saving: about 25 lines. The rename does not change line counts.

## Non-goals
- Do not change the behavior or messages of `validateLumpcodeProjectRoot` or `getProjectName`, and do not merge them.
- Do not add a callback wrapper such as `withValidProject`.
- Do not fold `readProjectLocalConfig` or `createCliLogger` into the helper.
- Change only packages/apps/cli, plus the one memory line.

## Acceptance criteria
- [ ] `utils/validateCurrentLumpProjectRoot/` is renamed to `utils/validateLumpcodeProjectRoot/`, and no `validateCurrentLumpProjectRoot` reference is left in the repo outside completed backlog items
- [ ] `packages/apps/cli/src/utils/getValidatedProjectName/{main.ts,index.ts}` exist and are exported from `utils/index.ts`
- [ ] All 13 listed commands call `getValidatedProjectName` and no longer import the validator
- [ ] `utils/getValidatedProjectName/unit.test.ts` uses real temp fixtures (`createTempTestDirs`, `initLocalGitRepo`) and covers three cases: a missing `.lumpcode` fails with the root-validation message; a valid root with a missing or invalid `project.json` fails with the `getProjectName` message; a valid root with a valid `project.json` returns the name
- [ ] `npm run check-types`, `npm run lint`, `npm run build -w=@lumpcode/cli` and `npm run test -w=@lumpcode/cli` pass
