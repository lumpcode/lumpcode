# Requirements: `contexts-migrate` (contract)

| Field | Value |
| --- | --- |
| **Backlog** | `contexts-migrate` · priority **28** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `contexts` (the field, `sourceContexts`, `matchFiles`, `fromPathTemplate`, the inference) |
| **Packages** | the website's install prompt (its lump snippet only), `@lumpcode/cli` (load validation, `jsConfigToRunLumpInput`, `LumpJsConfig`, the `setup` / `lump-create` scaffolds), `cli-types`, `@lumpcode/recipes`, this repo's `.lumpcode/` lumps and template |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical (decisions 1, 3 and 15, the removed-fields table). This file scopes the ticket and fixes what the parent leaves to it. On a conflict, the parent wins. |

## Problem statement and motivation

After `contexts`, two ways to source contexts coexist: the `contexts` field and the four old fields, which `resolveLegacyContexts` turns into a `contexts` function inside the CLI. The recipes, the scaffolds and this repo's lumps still use the old fields. This ticket moves every user to `contexts`, then deletes the old fields.

## Goals

Implement the contract half of parent decisions 1 and 3, and decision 15 for the four sourcing fields:

1. **Recipes and kit.** `backlogGetContextListFn` becomes `backlogContexts` (`packages/recipes/src/recipes/backlog/contexts.ts`; `getContextListFn.ts` is deleted). `abstractionFinderContextList`, `ephemeralContextListFn`, `folderBacklogContexts` and `ymlBacklogContexts` return `ContextsFn` and read `files()` and `discoveryBranch` from `ContextsInput`; their exported names stay. Recipes set `contexts` before `workflow`, and their `Omit` lists name `contexts`.
2. **Scaffolds.** In `setup`, `contextMatchFnStubSource` becomes `contextsStubSource`: an async `contexts({ files })` with today's filter (suffix, no directory, no `node_modules`) and name rule. In `lump-create`, `workflowStubSource` writes an async `contexts({ files })` over `src/*.ts` (variable `FILE`) instead of `contextListJson`. Both write `contexts` before `workflow` and keep a type-only import, so they run with no install.
3. **This repo.** The seven lumps on `getContextListFn` (`autoTriage`, `bugHunter`, `ideasToBacklog`, `polisher`, `presetSmoke`, `trimmer`, `writer`) move to `contexts`, written before `workflow`. The template's `defineLump` becomes `defineLump<V, RV, CV>` and forwards `CV` to `defineConfig`, so a lump keeps its inference through the template. The rest of the template (agent defaults, the `lumpVariables` cast) is `agent-config`'s.
4. **Install prompt.** `packages/apps/website/app/assets/install-prompt.md` writes the first lump with `contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' })` (imported from `lumpcode`) before `workflow`, instead of `contextListJson`. Minimal edit: `installPromptDryRun.unit.test.ts` runs `lump-plan` on it and must stay green; the `docs` ticket polishes the prose later.
5. **Removal.** `contexts` becomes required in `LumpJsConfig`. `CONTEXTS_REQUIRED` (`contexts is required: a list of contexts or a function returning one.`) replaces the `Either contexts, getContextListFn, …` check, and the "not both" check goes. The four fields join `REMOVED_IN_0_12`, after the earlier tickets' entries, in `removed-fields`' format:
   - `getContextListFn`: `contexts (the same function; call files() instead of reading codeBasePaths)`
   - `contextMatchFn`: `contexts: matchFiles(...) from lumpcode`
   - `contextListJson`: `contexts: a list of contexts, fromPathTemplate(...) from lumpcode, or a function that reads the file`
   - `contextOptionsFn`: `fromPathTemplate(template, { options }) from lumpcode, or options on each context`

   `getContextListFn`, `contextMatchFn` and `contextOptionsFn` leave `MODULE_PATH_FIELDS`. A lump with an old field and no `contexts` fails at the removed-field check, which names it (parent decision 15).

## What it removes

- `getContextListFn`, `contextMatchFn`, `contextListJson`, `contextOptionsFn` in `LumpJsConfig`, and `ContextListJsonTemplate` / `ContextListJsonValue`.
- In `jsConfigToRunLumpInput`: `resolveLegacyContexts`, `parseContextListJsonValue`, `parseStaticContextList`.
- The CLI types `GetContextListFn`, `GetContextListFnInput`, `GetContextListFnOutput`, `ContextMatchFn`, `ContextOptionsFn` and their `cli-types` exports; `defineGetContextListFn`, `defineContextMatchFn`, `defineContextOptionsFn`.
- `backlogGetContextListFn`; `contextMatchFnStubSource`.
- The `__fixtures__/local-config/lumps/my-lump/` module files of those fields (`getContextList.ts`, `getContextList.js`, `contextMatch.ts`, `contextOptions.ts`).

## Testing strategy

Tests are written first. Every test and generated fixture that sets an old field moves to `contexts` (mechanical). The old-field cases of `contextList.unit.test.ts` become removed-field cases. New cases: the four `REMOVED_IN_0_12` entries in one message, `CONTEXTS_REQUIRED`; the `setup` and `lump-create` stubs plan one context per matching file; recipe and kit tests call `contexts` with a `ContextsInput`.

## Acceptance criteria

- A lump with `getContextListFn` fails `lump-plan` and `run` with the removed-fields line naming it and `contexts`; a lump with no `contexts` fails with `CONTEXTS_REQUIRED`.
- A fresh `setup` stub and a fresh `lump-create` stub pass `lump-plan` with no project install, and write `contexts` before `workflow`.
- `grep` finds the four old field names in no production source (`packages/**/src` outside tests) except `REMOVED_IN_0_12`, and in no `.lumpcode/` lump or template.
- The install prompt's lump uses `contexts` and `installPromptDryRun.unit.test.ts` passes.
- Every repo lump passes `lump-plan`; `npm run check-types` and every package's tests pass.
