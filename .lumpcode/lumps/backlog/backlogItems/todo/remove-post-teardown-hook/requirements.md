# Requirements: Remove `postTeardownWorkspace*` and switch repo template to `followup` (`remove-post-teardown-hook`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **34** · type **removal** |
| **Status** | Pending implementation (held `manual: true` until a nightly containing `followup` and `openPr` is pinned in `.lumpcode/package.json` via `npm run lumps:pin-nightly`) |
| **Depends on** | `followup` |
| **Packages** | `@lumpcode/cli` (`LumpJsConfig`, `validateLumpJsConfigFields`, `jsConfigToRunLumpInput`, `composeLumpWorkspaceFns`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, docs), `@lumpcode/cli-types` (`src/types.ts`), `@lumpcode/recipes` (`openPrPostTeardown`), `.lumpcode/templates/main.ts`, `scripts/repo-template.unit.test.mjs`, `.agents/memory/`. `@lumpcode/core` stays unchanged |

Implements umbrella decision 16 and the `.lumpcode/templates/main.ts` portion of decision 17 from [../followup/requirements.md](../followup/requirements.md).

## Problem statement and motivation

`postSetupWorkspaceFn` and `postSetupWorkspaceCommand` were already removed in `0.12.0`. Once `prepare`, `finish`, `followup`, and kit `openPr` land in a pinned nightly, one-shot post-push actions (including opening a PR) live in `finish` and long-lived branch listeners live in `followup`, making `postTeardownWorkspaceFn`, `postTeardownWorkspaceCommand`, `openPrPostTeardown`, and `PostSetupWorkspaceFnInput` / `PostTeardownWorkspaceFn` obsolete. Sequencing this removal as a top-level item after nightly pin keeps `.lumpcode/templates/main.ts` and `repoLumps.unit.test.ts` green throughout `feature/followup`.

## Goals

1. Switch `.lumpcode/templates/main.ts` (`defineLump`) to wrap any lump's `finish` to open the PR via `openPr(...)` (without spawning a `followup` host for lumps that have no `followup`).
2. Remove `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` from `LumpJsConfig` and add both to `REMOVED_IN_0_12` in `validateLumpJsConfigFields`.
3. Remove `openPrPostTeardown`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, and `composeLumpWorkspaceFns` from workspace packages.
4. Update docs, migration guide, and `.agents/memory/` to drop removed hook references.

## Non-goals

- Removing core's internal `RunLumpInput.teardownWorkspaceFn`.
- Publishing or pinning the nightly itself (operator runs `npm run lumps:pin-nightly` before setting `manual: false`).

## Proposed behavior and UX

### `.lumpcode/templates/main.ts` (`defineLump`)

Replaces `openPrPostTeardown` so every repo lump opens its PR in `finish` while allowing lumps to define their own `finish` and `followup`.
- Imports `openPr` instead of `openPrPostTeardown` from `'lumpcode'`.
- When `OPEN_PR` is `true`, wraps `config.finish`:
  - Runs `config.finish(input)` if present, and when `input.branch !== undefined`, calls `openPr({ provider: 'github', branch: input.branch, contexts: input.contexts, workspacePath: input.workspacePath, signal: input.signal })` (returning the PR result or the lump's own `finish` result).
- When `OPEN_PR` is `false`: passes `config.finish` through unchanged.
- Preserves `<V, RV, CV, C, P, FR>` inference on `defineLump`.

### Config validation (`validateLumpJsConfigFields`)

- Remove `'postTeardownWorkspaceFn'` from `MODULE_PATH_FIELDS`.
- Add to `REMOVED_IN_0_12`:
  - `{ field: 'postTeardownWorkspaceFn', replacement: 'use finish() in config.ts (or followup() for long-lived listeners)' }`
  - `{ field: 'postTeardownWorkspaceCommand', replacement: 'use finish() in config.ts (or followup() for long-lived listeners)' }`

### Removed surfaces

- `@lumpcode/cli`: drop `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` from `LumpJsConfig`; delete `PostSetupWorkspaceFnInput.ts`, `PostTeardownWorkspaceFn.ts`, `composeLumpWorkspaceFns/`, and `resolvePostWorkspaceHook` (plus unused `skipPostWorkspaceHooks` in `jsConfigToRunLumpInput` / `planLumpFromJsConfig`).
- `@lumpcode/cli-types`: remove `PostSetupWorkspaceFnInput` and `PostTeardownWorkspaceFn` exports from `src/types.ts`.
- `@lumpcode/recipes`: move/ensure `OPEN_PR_PROVIDERS` and `OpenPrProvider` live in `src/kit/openPr/`, delete `src/kit/openPrPostTeardown/`, and drop `openPrPostTeardown` from `src/kit/index.ts`.

## Technical approach

1. **`.lumpcode/templates/main.ts`** and **`scripts/repo-template.unit.test.mjs`**: switch `defineLump` to the `followup` + `openPr` wrapper and update template tests.
2. **`packages/recipes/src/kit/`**: ensure `OPEN_PR_PROVIDERS` / `OpenPrProvider` export from `src/kit/openPr/`, delete `src/kit/openPrPostTeardown/`, update `src/kit/index.ts`.
3. **`packages/apps/cli/src/`** and **`packages/apps/cli/cli-types/src/types.ts`**: remove `postTeardownWorkspace*`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, `composeLumpWorkspaceFns`, `resolvePostWorkspaceHook`; add both fields to `REMOVED_IN_0_12`; update affected tests.
4. **Docs & memory**: update `DOCS/reference/migrate-0-12.md`, config/recipes docs, `.agents/memory/` (`domain/recipes.md`, `domain/repo-lumps.md`, `code-conventions/cli-framework.md`), and root `AGENTS.md`.

## Testing strategy

- `validateLumpJsConfigFields` tests: both removed fields fail with the `REMOVED_IN_0_12` error.
- `scripts/repo-template.unit.test.mjs`: `defineLump` injects the `followup` wrapper calling `openPr` via `once(..., 'template-open-pr')`, calls `close()` when no lump `followup` is set, and runs the lump's `followup` after `openPr` when set.
- `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts`: every repo lump validates with zero warnings.
- Delete obsolete `composeLumpWorkspaceFns` and `openPrPostTeardown` tests; adapt any CLI tests passing `postTeardownWorkspace*`.

## Docs updates

- Add `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` -> `followup` (`openPr` / `onClose`) to `packages/apps/cli/DOCS/reference/migrate-0-12.md`.
- Remove `postTeardownWorkspace*` and `openPrPostTeardown` from active config/recipes docs, `.agents/memory/`, and root `AGENTS.md`.

## Acceptance criteria

- `.lumpcode/templates/main.ts` wraps any lump's `followup` with `openPr` via `once(..., 'template-open-pr')` and calls `close()` when no lump `followup` is defined; `repo-template.unit.test.mjs` and `repoLumps.unit.test.ts` pass.
- Setting `postTeardownWorkspaceFn` or `postTeardownWorkspaceCommand` fails config load with the `REMOVED_IN_0_12` error.
- `openPrPostTeardown`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, and `composeLumpWorkspaceFns` are deleted and `npm run build`, `npm run check-types`, `npm run lint`, and all unit/E2E tests pass.
- No active doc or memory file presents `postTeardownWorkspace*` or `openPrPostTeardown` as current API.
