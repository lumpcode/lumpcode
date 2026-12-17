# Requirements: Remove lifecycle hooks

| Field | Value |
| --- | --- |
| **Backlog** | `remove-lifecycle-hooks` · priority **25** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `removed-fields` (owns `REMOVED_IN_0_12`) |
| **Packages** | `@lumpcode/core` (types, `runLump`, `runContextList`, `createWorkflowRuntime`, README), `@lumpcode/cli` (config load, `createCliAgent`, presets, command module loader), `cli-types` (helpers and re-exports) |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

`setupFn`, `teardownFn` and the mutable `contextRunState` are per-context hooks from the steps era. A workflow does the same with plain code: a local variable, a `try/finally`, and the result's `variables` as the trace. A command module's `setup` duplicates its `createSession` in every preset, and its `teardown` is empty. `createCliAgent` runs `setup` on the first use of a command tag, even for `agent.session()`, so Codex and OpenCode create a session nobody prompts.

## Goals

Implement parent decisions [8](../../requirements.md#key-decisions) and [16](../../requirements.md#key-decisions):

1. **Core.** Delete the types `SetupFn`, `TeardownFn`, `ContextRunState` and their exports. Remove `RunLumpInput.setupFn` / `teardownFn`, `WorkflowInput.contextRunState`, `CreateAgentInput.contextRunState`, the `contextRunStateList` input of `BranchFn` (always empty today: the branch is named before any context runs), `HistoryEntry.contextRunState`, and `contextRunStateList` from `runContextList`'s result and `RunLumpOutput.result`. Per context, `runContextList` runs the workflow, then git add and commit: nothing runs between. `contextResults[i].result.variables` and the workflow history entry's `variables` already carry the trace and stay as they are; prompt and shell history entries carry no state.
2. **Lump config.** `LumpJsConfig` loses `setupFn` / `teardownFn` (they come from `RunLumpInput`). `jsConfigToRunLumpInput` drops their resolution and `composeSetupFn` / `composeTeardownFn`. Two `{ field, replacement }` entries join `REMOVED_IN_0_12` (shape owned by `removed-fields`): `setupFn` → `run that code at the start of workflow and return what it records as variables`; `teardownFn` → `run it in a finally block in workflow`; both leave `MODULE_PATH_FIELDS`. `contextRunState` is a workflow input, not a config field: it is not listed.
3. **Command modules.** `AgentCommandModule` loses `setup` / `teardown`; the six built-in presets (`packages/apps/cli/src/presets/commands/*.js`) delete them. In `createCliAgent`, loading a command no longer calls anything and no `<command>Setup` key is written. `agent.prompt()`'s default session comes from `createSession` (a UUID when the module has none), allocated on the first `prompt()` call, like `agent.session()`. A module object given as the command (default or `agent.session(mod)`) also gets its sessions from its `createSession`; today only tags do.
4. **Rejection.** One owner, `rejectCommandLifecycleExports({ module, name })` → `Success<void> | Failure<string>` in `packages/apps/cli/src/utils/rejectCommandLifecycleExports/`. It fails when the module has a `setup` or `teardown` export of any value. Callers, and no other place: `loadCommandModule` in `jsConfigToRunLumpInput` (tags, file references, presets; the default tag loads with the config, so `lump-plan` fails), and `createCliAgent` for a module object, on its first use. Message (lists only the exports found):
   `Command module '<name>' exports setup and teardown, removed in 0.12.0: createSession alone creates sessions. Delete them. See <MIGRATE_0_12_DOCS_URL>`
   Presets get no special case: `preset-version-sync` keeps the installed presets current, so a stale 0.11 preset never reaches this check.
5. **Authoring helpers.** Delete `defineSetupFn`, `defineTeardownFn`, `defineCommandSetup`, `defineCommandTeardown` from `cli-types`, and the `SetupFn`, `TeardownFn`, `ContextRunState` re-exports. `defineCommandModule` stays, with the narrower type.
6. **Leftovers.** `planLumpFromJsConfig` stops passing `contextRunStateList` to `branchFn`. The unused `ChatHistoryItem.contextRunState` goes. `packages/core/README.md` drops the `setupFn`, `teardownFn` and `contextRunState` sections and the diagram nodes (core-only docs; `DOCS/` and the website belong to `docs`).

Already true, checked: no recipe, kit helper, repo lump, template or scaffold reads `contextRunState` or sets `setupFn` / `teardownFn` (only recipe tests build a `WorkflowInput` with `contextRunState: {}`); worker telemetry no longer exists.

## What it removes

The types and fields above, `composeSetupFn`, `composeTeardownFn`, `PreparedCommand.setupSessionId`, the four `define*` helpers, every preset's `setup` / `teardown`, and the test fixtures that only served them (`__fixtures__/local-config/hooks/setup.*`, `teardown.*`, unused since `removed-fields` deleted their test).

## Testing strategy

Tests first (`expect-test.yml`). Core unit tests prove the loop order without hooks, `contextResults` carrying each context's `variables`, and no `contextRunStateList` in the output. One integration test on temporary config folders (`workflowAgentSessions.integration.test.ts`) proves the default `agent.prompt()` session comes from `createSession`, that `agent.session()` on a tag creates exactly one session, and that a module with `setup` fails the load with the message above. A preset test proves no built-in preset exports `setup` or `teardown`. Type tests prove `WorkflowInput` has no `contextRunState`. Every test, fixture and E2E harness module that still sets or expects these fields is updated.

## Acceptance criteria

- `rg 'setupFn|teardownFn|contextRunState|SetupFn|TeardownFn' packages .lumpcode --glob '!**/DOCS/**' --glob '!**/website/**' --glob '!**/backlogItems/**'` finds only the `REMOVED_IN_0_12` entries and their tests.
- A lump with `setupFn` or `teardownFn` fails `lump-plan` and `run` with the `removed-fields` message naming both replacements.
- No built-in preset exports `setup` or `teardown`; `agent.prompt()` gets its default session from `createSession` (test).
- A command module exporting `setup` or `teardown` fails with the message naming `createSession`; the check lives only in `rejectCommandLifecycleExports`.
- `RunLumpOutput.result` has no `contextRunStateList`; `contextResults[i].result.variables` is the workflow's returned `variables`.
- `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
