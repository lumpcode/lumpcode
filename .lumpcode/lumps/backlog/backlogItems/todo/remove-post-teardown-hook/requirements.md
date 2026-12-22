# Requirements: Remove `postTeardownWorkspace*` and switch repo template to `followup` (`remove-post-teardown-hook`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **34** · type **removal** |
| **Status** | Pending implementation (held `manual: true` until a nightly containing `followup` and `openPr` is published and pinned in `.lumpcode/package.json` via `npm run lumps:pin-nightly`) |
| **Depends on** | `followup` |
| **Packages** | `@lumpcode/cli` (`LumpJsConfig`, `validateLumpJsConfigFields`, `jsConfigToRunLumpInput`, `composeLumpWorkspaceFns`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, docs), `@lumpcode/cli-types` (`src/types.ts`), `@lumpcode/recipes` (`openPrPostTeardown`), `.lumpcode/templates/main.ts`, `scripts/repo-template.unit.test.mjs`, `.agents/memory/`. `@lumpcode/core` stays unchanged |

Implements umbrella decision 16 and the `.lumpcode/templates/main.ts` portion of decision 17 from [../followup/requirements.md](../followup/requirements.md).

## Problem statement and motivation

`postSetupWorkspaceFn` and `postSetupWorkspaceCommand` were already removed in `0.12.0`. With `followup` and kit `openPr` landed, every post-push action (including opening a PR) lives in `followup`, so `postTeardownWorkspaceFn`, `postTeardownWorkspaceCommand`, `openPrPostTeardown`, and the awkwardly named `PostSetupWorkspaceFnInput` / `PostTeardownWorkspaceFn` types are obsolete. Removing them in a separate top-level item after pinning the nightly keeps `.lumpcode/templates/main.ts` and `repoLumps.unit.test.ts` green across the entire `feature/followup` branch and `dev`.

## Goals

1. Switch `.lumpcode/templates/main.ts` (`defineLump`) to wrap any lump's `followup` in a parent `followup` that opens the GitHub PR via `once(..., 'template-open-pr')` (when `branch !== undefined`) and calls `config.followup(input)` if present or `close()` immediately otherwise.
2. Remove `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` from `LumpJsConfig` and add both to `REMOVED_IN_0_12` in `validateLumpJsConfigFields`.
3. Remove `openPrPostTeardown` from `@lumpcode/recipes` and remove `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, and `composeLumpWorkspaceFns` from `@lumpcode/cli` / `@lumpcode/cli-types`.
4. Update docs, migration guide, and `.agents/memory/` so no reference to the removed hook or `openPrPostTeardown` remains as an active API.

## Non-goals

- Removing core's internal `RunLumpInput.teardownWorkspaceFn` (internal engine hook stays in `@lumpcode/core`).
- Publishing or pinning the nightly itself (operator runs `npm run lumps:pin-nightly` before unsetting `manual: true` on this item).

## Proposed behavior and UX

### `.lumpcode/templates/main.ts` (`defineLump`)

- Imports `openPr` (instead of `openPrPostTeardown`) from `'lumpcode'`.
- When `OPEN_PR` is `true`, wraps `config.followup` into a parent `followup`:
  - If `input.branch !== undefined`: calls `await input.once(() => openPr({ provider: 'github', branch: input.branch!, contexts: input.contexts, workspacePath: input.workspacePath }), 'template-open-pr')`.
  - If `config.followup` is defined: calls `await config.followup(input)`.
  - Otherwise: calls `await input.close()`.
- When `OPEN_PR` is `false`: passes `config.followup` through unchanged.
- Preserves `<V, RV, CV, C>` type inference on `defineLump`.

### Config validation (`validateLumpJsConfigFields`)

- Remove `'postTeardownWorkspaceFn'` from `MODULE_PATH_FIELDS`.
- Add both entries to `REMOVED_IN_0_12`:
  - `{ field: 'postTeardownWorkspaceFn', replacement: 'move post-push work into followup (using openPr or onClose)' }`
  - `{ field: 'postTeardownWorkspaceCommand', replacement: 'move post-push work into followup (using shell or onClose)' }`
- Passing either field in a lump config fails load with the standard `Lump fields removed in 0.12.0` message and migration link.

### Removed surfaces

- `@lumpcode/cli`: remove `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` from `LumpJsConfig`, delete `PostSetupWorkspaceFnInput.ts`, `PostTeardownWorkspaceFn.ts`, `composeLumpWorkspaceFns/`, and `resolvePostWorkspaceHook` (plus unused `skipPostWorkspaceHooks` parameter in `jsConfigToRunLumpInput` / `planLumpFromJsConfig`).
- `@lumpcode/cli-types`: remove `PostSetupWorkspaceFnInput` and `PostTeardownWorkspaceFn` exports from `src/types.ts`.
- `@lumpcode/recipes`: delete `src/kit/openPrPostTeardown/` and remove `openPrPostTeardown` from `src/kit/index.ts` (keep `OPEN_PR_PROVIDERS` and `OpenPrProvider` exported from `src/kit/openPr/`).

## Technical approach

1. **`.lumpcode/templates/main.ts`** and **`scripts/repo-template.unit.test.mjs`**: switch `defineLump` to the `followup` + `openPr` wrapper and update template tests.
2. **`packages/recipes/src/kit/`**: ensure `OPEN_PR_PROVIDERS` and `OpenPrProvider` live in `src/kit/openPr/` (not `openPrPostTeardown/`), delete `src/kit/openPrPostTeardown/`, and update `src/kit/index.ts`.
3. **`packages/apps/cli/src/`** and **`packages/apps/cli/cli-types/src/types.ts`**: remove `postTeardownWorkspace*` fields, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, `composeLumpWorkspaceFns`, and `resolvePostWorkspaceHook`; add both fields to `REMOVED_IN_0_12` in `validateLumpJsConfigFields`; update `jsConfigToRunLumpInput`, `planLumpFromJsConfig`, and affected tests.
4. **Docs and `.agents/memory/`**: update `packages/apps/cli/DOCS/reference/migrate-0-12.md`, config reference, recipes reference, and `.agents/memory/` (`domain/recipes.md`, `domain/repo-lumps.md`, `code-conventions/cli-framework.md`, root `AGENTS.md` "What not to do" line on `postTeardownWorkspace*`).

## Testing strategy

- **Unit/Integration (`packages/apps/cli`, `packages/recipes`, `scripts/`)**:
  - `validateLumpJsConfigFields` tests: `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` fail with the `REMOVED_IN_0_12` error.
  - `scripts/repo-template.unit.test.mjs`: `defineLump` injects the `followup` wrapper calling `openPr` via `once(..., 'template-open-pr')`, calls `close()` when the lump has no `followup`, and calls the lump's `followup` after `openPr` when one is provided.
  - `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts`: every repo lump under `.lumpcode/lumps/` validates with zero warnings.
  - Delete obsolete tests for `composeLumpWorkspaceFns` and `openPrPostTeardown`; adapt any CLI tests that passed `postTeardownWorkspaceFn`/`Command`.

## Docs updates

- Update `packages/apps/cli/DOCS/reference/migrate-0-12.md` to list `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` -> `followup` (`openPr` / `onClose`).
- Remove `postTeardownWorkspace*` and `openPrPostTeardown` from config and recipes docs, and update `.agents/memory/` and root `AGENTS.md`.

## Acceptance criteria

- `.lumpcode/templates/main.ts` wraps any lump's `followup` with `openPr` via `once(..., 'template-open-pr')` and calls `close()` when the lump defines no `followup`; `repo-template.unit.test.mjs` and `repoLumps.unit.test.ts` pass.
- Setting `postTeardownWorkspaceFn` or `postTeardownWorkspaceCommand` fails config load with the `REMOVED_IN_0_12` error.
- `openPrPostTeardown`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, and `composeLumpWorkspaceFns` no longer exist in the workspace packages (`npm run build`, `npm run check-types`, `npm run lint`, and all unit/E2E tests pass).
- No active doc or memory file presents `postTeardownWorkspace*` or `openPrPostTeardown` as current API.
