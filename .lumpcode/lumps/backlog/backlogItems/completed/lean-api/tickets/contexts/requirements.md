# Requirements: `contexts` (expand)

| Field | Value |
| --- | --- |
| **Backlog** | `contexts` · priority **27** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `workflow-once` (the chain: `removed-fields` left `REMOVED_IN_0_12`, `MODULE_PATH_FIELDS` and the check order) |
| **Packages** | `@lumpcode/core` (types, the one sourcing path), `@lumpcode/cli` (config field, plan, branch discovery, kit helpers), `cli-types` / `cli-utils` |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical (decisions 1 to 5 and 7, the `contexts` interface). This file scopes the ticket and fixes what the parent leaves to it. On a conflict, the parent wins. |

## Problem statement and motivation

A lump sources contexts four ways (`getContextListFn`, `contextMatchFn`, `contextListJson`, `contextOptionsFn`), resolved by `resolveGetContextListFn` in `jsConfigToRunLumpInput`. Core walks the repo (`getCodeBasePaths`) before every call, even for a lump that never reads the file list. Context variables are flat strings, numbers and booleans. `defineConfig` wraps its argument in `NoInfer`, so `workflow` sees `context.variables` and `lumpVariables` untyped.

This ticket is the expand half: it adds `contexts` and everything behind it, while the four old fields keep working. `contexts-migrate` moves every user to `contexts` and deletes them.

## Goals

Implement parent decisions 1 to 5 and the typing half of 7:

1. **Core types** in `packages/core/src/types/Contexts.ts`: `Contexts<CV, LV>` (the list or the function), `ContextsFn<CV, LV>` (the function form, what kit helpers return), `ContextsInput<LV>`, and `LumpTrigger` (moved there). Core `GetContextListFn.ts` is deleted. `Context<V extends JsonObject = JsonObject>`.
2. **Core input.** `RunLumpInput.contexts` replaces `getContextListFn`; `RunLumpInput` gains `discoveryBranch?: string` (omitted: `baseBranch`).
3. **One sourcing path, owned by core `sourceContexts`** (`packages/core/src/helpers/sourceContexts/`). It builds `ContextsInput`, takes the list or awaits the function, and returns `validateContexts`' result. `files()` runs `getCodeBasePaths` on `projectRoot` on its first call only and caches the promise. A git failure rejects with `Failed to get code base paths: <reason>`. An author throw propagates. Callers: `getToDoContextList` / `getReservedContextList`, `planLumpFromJsConfig`, and the raw list a `baseBranch` function receives in `jsConfigToRunLumpInput`. Nothing else calls `getCodeBasePaths` to source contexts.
4. **Validation, owned by core `validateContexts`** (replaces `validateContextListNames`), with these messages:
   - Not an array: `contexts must return a list of contexts (got <kind>).`
   - An item without a string `name`: `contexts[<i>] is not a context (needs a name and variables).`
   - Name format and duplicates: today's two messages, unchanged.
   - `variables` not a plain object: `Context "<name>": variables must be a JSON object.`
   - A value, nested ones included, that is not JSON (string, finite number, boolean, null, array, plain object): `Context "<name>": variables.<path> is not a JSON value (got <kind>).` A key whose value is `undefined` is dropped, as `JSON.stringify` drops it.
   - `options.priority` not a number, `options.dependsOnContexts` not an array of strings: `Context "<name>": options.<key> …`.
5. **The CLI field.** `contexts?: Contexts<CV, V>` in `LumpJsConfig` (optional until `contexts-migrate` makes it required). `jsConfigToRunLumpInput` passes `contexts` and the concrete discovery branch to `RunLumpInput`, and keeps its memo: one `RunLumpInput` calls the author's function once. In `validateLumpJsConfigFields`, after `WORKFLOW_REQUIRED`:
   - A lump needs `contexts` or one of `getContextListFn`, `contextMatchFn`, `contextListJson`. With none, today's failure in `jsConfigToRunLumpInput` moves here and names the new field first: `Either contexts, getContextListFn, contextMatchFn or contextListJson must be provided.` (`CONTEXTS_REQUIRED` and its message are `contexts-migrate`'s.)
   - `contexts` with an old sourcing field fails: `Set contexts or <field>, not both.` (the first old field found).
   - `contexts` joins `MODULE_PATH_FIELDS`. Anything else that is not an array or a function fails with `contexts must be a list of contexts or a function (got <kind>).`
6. **Old fields, converted inside the CLI.** `resolveLegacyContexts` (private to `jsConfigToRunLumpInput/main.ts`, replaces `resolveGetContextListFn`) turns the old fields into one `ContextsFn`: `getContextListFn` gets `codeBasePaths: await files()`, `contextMatchFn` runs through `matchFiles`, a `contextListJson` template through `fromPathTemplate` with `contextOptionsFn` as `options`. Behavior is unchanged, except that the result now passes `validateContexts`. `contexts-migrate` deletes it.
7. **Kit helpers** in `@lumpcode/cli` utils, exported by `cli-utils/src/utils.ts`, so from the `lumpcode` root. Names are final:
   - `matchFiles(match)` (`packages/apps/cli/src/utils/matchFiles/`). `match(file: CodeBasePath, input: ContextsInput<LV>)` returns a `Context<CV>`, `null` or `undefined`, possibly as a promise. It walks `input.files()` in order. Merge rule kept from `contextMatchFn`: for one name, variables and `options` merge shallowly, the later match wins, the first match fixes the order.
   - `fromPathTemplate(template, { options }?)` (`packages/apps/cli/src/utils/fromPathTemplate/`, the code of `makeGetContextListFnFromTemplate`, moved and deleted there). Placeholder, modifier, naming, required-key and sort rules are unchanged; the custom-modifiers parameter goes. `options(context)` replaces `contextOptionsFn`. Variables are typed `Record<keyof template, string>`.
8. **Types flow** (decision 5 and 7). `CV` is added last, default `JsonObject`: `WorkflowInput<V, CV>`, `WorkflowFn<V, RV, CV>`, `RunLumpInput<V, RV, CV>`, `LumpJsConfig<V, RV, CV>`, `defineConfig<V, RV, CV>`. Both `defineConfig` copies (`cli-types/src/helpers/defineConfig.ts`, canonical, and `packages/apps/cli/src/utils/defineConfig/main.ts`) drop `NoInfer`, so they infer `V` from `lumpVariables` and `CV` from `contexts`; explicit generics still work; no `lumpVariables` gives `LumpVariables`, whose `Record<string, unknown>` bound stays. Reuse stays one spread (decision 7). The inference-order limit is accepted, with no workaround: an inline `contexts` function written after `workflow` gives `JsonObject` variables and no error.
9. **Public types.** `cli-types/src/types.ts` exports `Contexts`, `ContextsFn`, `ContextsInput`, `LumpTrigger`. The CLI's `GetContextListFn.ts` defines `GetContextListFnOutput` itself (core's is gone), so the old public names still export until `contexts-migrate`.

## What it removes

Core `GetContextListFn` / `GetContextListFnInput` (`GetContextListFnOutput` moves to the CLI), `validateContextListNames`, `makeGetContextListFnFromTemplate`, `createGetContextListFromMatchFn`, the eager `getCodeBasePaths` calls in `getToDoContextList`, `planLumpFromJsConfig` and `jsConfigToRunLumpInput`, `NoInfer` in both `defineConfig` copies.

## Testing strategy

Tests are written first, on real git repos under `os.tmpdir()`.

| Level | What |
| --- | --- |
| Core unit | `sourceContexts`: no `files()` call means no scan (projectRoot outside git succeeds); two calls, one scan; list or function; `trigger` and `discoveryBranch` reach the input. `validateContexts`: every message, nested JSON, an `undefined` key dropped. `getToDoContextList` and `runLump` through `contexts`. |
| CLI unit | The field: list, function, memo, no sourcing field at all, both set, wrong kind, string (module-path message). Each old field still sources the same contexts. `lump-plan` with only `contexts` and `workflow`. `matchFiles`, `fromPathTemplate`. |
| Type | Inference of `context.variables` and `lumpVariables` (list, kit helpers, inline function first); the inline function after `workflow` compiles with `JsonObject`; the reuse spread; a template-shaped wrapper keeps inference. |
| Loader | A lump that spreads another lump's config and overrides one `lumpVariables` key loads with the merged values. |

## Acceptance criteria

- A lump with only `contexts` and `workflow` passes `lump-plan`. A lump still on `getContextListFn`, `contextMatchFn` or `contextListJson` plans the same contexts as before.
- A `contexts` function that does not call `files()` triggers no repo walk (test).
- `context.variables.FILE` and `lumpVariables.x` are typed in `workflow` without annotation (type test). The reuse spread type-checks and loads.
- Nested object variables run and appear in `lump-plan --json`; a `Date` value fails naming the context.
- `getCodeBasePaths` is called for sourcing only in `sourceContexts`; context validation exists only in `validateContexts`.
- `npm run check-types` and every package's tests pass; every repo lump runs unchanged.
