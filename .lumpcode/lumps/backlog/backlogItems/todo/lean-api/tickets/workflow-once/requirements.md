# Requirements: `once` in the workflow

| Field | Value |
| --- | --- |
| **Backlog** | `workflow-once` · priority **26** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `remove-lifecycle-hooks` (and through it `removed-fields`, which owns `REMOVED_IN_0_12`) |
| **Packages** | `@lumpcode/core` (`WorkflowInput`, `createWorkflowRuntime`, `runContextList`), `@lumpcode/cli` (lump config, workspace hooks), `cli-types`; `@lumpcode/recipes` tests only |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Lump-specific preparation (install a tool, start a server, open a client) runs today in `postSetupWorkspaceFn` / `postSetupWorkspaceCommand`, a library hook spliced into the workspace setup command. After `orchestration-rearch`, `envFiles` and `refreshCommand` prepare every worktree, and what is left is plain workflow code that must run once per branch, not once per context.

## Goals

Implement parent decisions 9 and 10:

1. **`once<T>(fn: () => MaybePromise<T>, key = 'default'): Promise<T>`** in `WorkflowInput` (core type `Once` in `packages/core/src/types/Workflow.ts`).
2. **One store per batch.** The canonical owner is a new core helper `createOnce({ logger? }) → Once` (`packages/core/src/helpers/createOnce/`, exported from `@lumpcode/core`). `runContextList` creates one per call (one branch, one LumpExecution, shared mode included) and passes it to `createWorkflowRuntime`, which exposes it as `runtime.once`. `createWorkflowRuntime` called without one creates its own (scope: that one context). No other code keeps a once store.
3. **Semantics.** The first call with a key runs `fn` and stores its promise; a later call with that key, in the same or a later context of the batch, returns the stored value without running `fn`. Concurrent calls with one key share the in-flight promise (`fn` runs once). Values are any type, in memory, never persisted or serialized.
4. **`fn` throws or rejects** (conservative, not settled by the parent): nothing is stored, the error propagates to every caller waiting on that call, and the next call with that key runs `fn` again. A throw that reaches the workflow is a workflow throw, as today (the branch stops).
5. **Different callback warning.** A call whose `fn.toString()` differs from the first callback stored for that key logs once per key and batch, through the run logger (`logger.warn`, so `worker.log` on a worker): `once: key "<key>" was first used with a different callback; returning its stored value.` The stored value is still returned. Same source text with other captured values does not warn.
6. **Remove `postSetupWorkspaceFn` and `postSetupWorkspaceCommand`** from `LumpJsConfig`, `jsConfigToRunLumpInput` (destructuring, the mutual-exclusion check, the `resolvePostWorkspaceHook` call for setup) and `composeLumpWorkspaceFns` (setup returns the built-in setup unchanged). Add both to `REMOVED_IN_0_12` with the replacement `call once(() => prepare()) at the start of workflow; envFiles and refreshCommand prepare every worktree` (plain text, the `removed-fields` format); `postSetupWorkspaceFn` leaves `MODULE_PATH_FIELDS`.
7. **`postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` keep their behavior** (parent non-goal): `composeLumpWorkspaceFns` still wraps the teardown, its input keeps every other field, `skipPostWorkspaceHooks` still skips it on the plan path.

## What it removes

| Removed | Where |
| --- | --- |
| `PostSetupWorkspaceFn` type and file | `packages/apps/cli/src/types/PostSetupWorkspaceFn.ts`, `types/index.ts`, `cli-types/src/types.ts` |
| `PostSetupWorkspaceFnInput.workspaceStrategy`, the `WorkspaceStrategy` type and file | `types/PostSetupWorkspaceFnInput.ts`, `types/WorkspaceStrategy.ts`. The input type keeps its name (it is `PostTeardownWorkspaceFn`'s input and `openPrPostTeardown`'s; renaming it is left to `followup`). Its `contextResults` comment drops the "Setup: []" case. |
| The setup half of `composeLumpWorkspaceFns` | `utils/composeLumpWorkspaceFns/main.ts` (`atDirectory` stays: `makeLumpWorkspaceFns` uses it) |
| Fixture `hooks/postSetupWorkspace.js` | `utils/jsConfigToRunLumpInput/__fixtures__/local-config/hooks/` |

Already clean, verified: no JSON schema, `projectLocalConfigSchema`, `readLocalConfig` or `readProjectLocalConfig` carries `postSetupWorkspace*` (the `local.json` `workspaceStrategy` key is a different field and stays a warning, parent decision 15); this repo's template and lumps, the recipes and the `lump-create` scaffolds do not use it. Docs, website, `llms.txt`, `.agents/memory`, the `lumpcode` skill and the root `AGENTS.md` rule that names `postSetupWorkspace*` belong to `docs`.

## Testing strategy

Tests first (`expect-test.yml`). Unit tests of `createOnce` (first call, reuse, concurrency, throw, warning). Core integration through `runLump` with a real git repo: three contexts on one branch run `fn` once; a new `runLump` call runs it again; a throw is not stored. CLI integration through `runExecutor`: a three-context LumpExecution runs `once` once and the different-callback warning lands in `worker.log`. A config with `postSetupWorkspaceFn` or `postSetupWorkspaceCommand` fails the load. Type test: `once(() => 1)` is `Promise<number>`. Tests that use `postSetupWorkspaceFn` move to `once` or to `postTeardownWorkspaceFn`; tests that build a `WorkflowInput` by hand pass `createOnce()`.

## Acceptance criteria

- A workflow calling `once(() => prepare())` on a branch of three contexts runs `prepare` once, and every context gets its value (integration test).
- A different callback on a used key warns with the key name and returns the stored value; a throwing `fn` stores nothing and the next call runs it again.
- A lump with `postSetupWorkspaceFn` or `postSetupWorkspaceCommand` fails `lump-plan` and `run`, naming `once`.
- `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` run as before (existing tests pass).
- `postSetupWorkspace` appears in no production source (`packages/**/src` outside tests, `scripts`, `.lumpcode` templates and lumps) except `REMOVED_IN_0_12`.
- `createOnce` is the only once store.
