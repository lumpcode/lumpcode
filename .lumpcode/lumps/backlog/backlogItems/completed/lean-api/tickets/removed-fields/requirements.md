# Requirements: Removed fields

| Field | Value |
| --- | --- |
| **Backlog** | `removed-fields` · priority **24** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `preset-version-sync`. Every later `lean-api` ticket builds on its list |
| **Packages** | `@lumpcode/cli` (load validation, `jsConfigToRunLumpInput`, `LumpJsConfig`), `cli-types` (`FilePath` exports), `@lumpcode/recipes` (one type test), `DOCS/reference/migrate-0-12.md` (the strings this ticket prints) |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

`steps`, `prompt` and `registerCommands` only warn and are ignored, so a 0.11 lump half-loads. Every function field still accepts a module path string (`workflow: './workflow.ts'`), loaded by `resolveFnOrDefaultImport`. `skipCommitAndPush` is an operator test switch inside the lump. The sibling tickets need one place to declare the fields they remove.

## Goals

Implement parent decisions [12, 13 and 15](../../requirements.md#key-decisions):

1. **One list, one error.** `validateLumpJsConfigFields` (`packages/apps/cli/src/utils/validateLumpJsConfigFields/main.ts`) owns `REMOVED_IN_0_12: readonly RemovedLumpField[]`, with `RemovedLumpField = { field: string; replacement: string }`. `replacement` is plain text (no Markdown), lower case, no final period. A top-level key whose value is not `undefined` counts as found. All found fields give one failure, in list order, built by `removedFieldsMessage(found)`, on one line (the worker log and `lump-plan` print it whole):
   `Lump fields removed in 0.12.0: steps (write the lump's work as workflow), skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). See https://www.lumpcode.com/docs/reference/migrate-0-12`
2. **This ticket's entries**, in this order: `steps` (`write the lump's work as workflow`), `prompt` (`call agent.prompt() inside workflow`), `registerCommands` (`delete it: presets and command modules load on first use`), `skipCommitAndPush` (`return { push: false } from the workflow; mode: "shared" to try a lump`). The sibling tickets append theirs (`contexts-migrate`: the four sourcing fields; `agent-config`: `command`; `remove-lifecycle-hooks`: `setupFn`, `teardownFn`; `workflow-once`: `postSetupWorkspaceFn`, `postSetupWorkspaceCommand`). Adding an entry changes nothing else.
3. **Check order** in `validateLumpJsConfigFields`, first failure wins: removed fields, then module paths (goal 4), then required fields (`WORKFLOW_REQUIRED` today). Later required-field checks (`CONTEXTS_REQUIRED`) go after `WORKFLOW_REQUIRED`; once the old sourcing fields are in the list, a config with `getContextListFn` and no `contexts` fails at the removed-field check, which names it.
4. **No module paths.** `MODULE_PATH_FIELDS` (same file) lists the fields that take a function: `workflow`, `disabled`, `getContextListFn`, `contextMatchFn`, `contextOptionsFn`, `setupFn`, `teardownFn`, `postSetupWorkspaceFn`, `postTeardownWorkspaceFn`. A string value there fails with `modulePathFieldsMessage(found)`, one line:
   `Function fields take a function since 0.12.0, not a module path: workflow ('./workflow.ts'). Import the module in config.ts and pass the function, for example: import workflow from './workflow.ts'. See https://www.lumpcode.com/docs/reference/migrate-0-12`
   (the example uses the first field found). A ticket that removes a field moves it from `MODULE_PATH_FIELDS` to `REMOVED_IN_0_12`; `contexts` adds `contexts`. `baseBranch` (a string is a branch name) and `command` (a string is a preset tag or a file ref, `agent-config`'s) are not in the list.
5. **Never checked:** unknown keys (`toto`), keys of `lumpVariables`, the local config's `workspaceStrategy` (stays a warning in `readProjectLocalConfig`, which keeps importing `MIGRATE_0_12_DOCS_URL`).
6. **`skipCommitAndPush` removed** from `LumpJsConfig` and `jsConfigToRunLumpInput`: dedicated mode always gets `makeGatedGitFns` (with a git lock) or the core defaults; shared mode keeps `makeSharedNoopGitFns`. No run option or local setting replaces it.
7. **Docs strings.** In `DOCS/reference/migrate-0-12.md`, "Steps become a workflow" shows the new error and says the load fails (`run`, `lump-plan`, the worker skips the lump) instead of "ignored". The rest of the lean-API migration page is the `docs` ticket's.

## What it removes

- `REMOVED_FIELD_MESSAGES`, the warn-once set and `resetRemovedFieldWarnings`; the `logger` input of `validateLumpJsConfigFields` and of `getJsConfigFromLumpName` (only these warnings used it) and the `logger` argument of its six callers (`run`, `runLumpFromLumpName`, `planLumpFromJsConfig`, `discoverLoadableLumpNames`, `discoverBranch`, `runExecutor`).
- `resolveFnOrDefaultImport` (folder deleted). Its callers: `jsConfigToRunLumpInput` (`setupFn`, `teardownFn`, `workflow`, the `baseBranch` "FilePath module" branch, which is dead code since a string `baseBranch` returns earlier, `getContextListFn`, `contextMatchFn`, `contextOptionsFn`, `resolvePostWorkspaceHook`) and `resolveLumpDisabled` (loses its `options` argument; its three callers drop `lumpImportBasePath`). `resolveImportable` stays (config load, command modules).
- `FilePath` and `FilePathOrString` (`packages/apps/cli/src/types/`), their `cli-types` exports, and `| FilePath` in `LumpJsConfig` (the mapped `RunLumpInput` keys, `baseBranch`, `disabled`, `workflow`, the hooks). `contextListJson` becomes `string | ContextListJsonValue` until `contexts-migrate` removes it.

## Testing strategy

Unit tests on `validateLumpJsConfigFields` for the list, the order and both messages; load tests through `getJsConfigFromLumpName` and `lump-plan` (text and `--json`) on real lump folders under `os.tmpdir()`, since `run`, `lump-plan` and the worker share that load. Existing FilePath and `skipCommitAndPush` tests are deleted; tests that loaded a hook file now import it from `config.ts`.

## Acceptance criteria

- A lump with `steps` and `skipCommitAndPush` fails `lump-plan` and `run` with one line naming both, in list order, with their replacements and the migration link; the worker skips it with that line.
- A lump with `toto: 1` or `lumpVariables: { model: 'x', steps: 1 }` loads.
- `workflow: './workflow.ts'` or `disabled: './off.ts'` fails the load with the module-path message; the same module imported in `config.ts` loads.
- `defineConfig({ workflow: './workflow.ts' })` and `defineConfig({ skipCommitAndPush: true, … })` are type errors.
- `resolveFnOrDefaultImport`, `FilePath` and `REMOVED_FIELD_MESSAGES` appear in no production source (`packages/**/src` outside tests), and `skipCommitAndPush` only in `REMOVED_IN_0_12`.
