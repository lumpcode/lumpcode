# Recipes and kit

Behavior of `@lumpcode/recipes` (`packages/recipes/src/`): recipe factories, kit helpers, and `backlogItems/` conventions.

### Layering & generics
- **Two layers**: **recipes** (`backlog`, `featureBacklog`, `abstractionFinder`, `abstractionBacklog`; `…Steps` removed in 0.12.0) return a whole `LumpJsConfig`; the **kit** (`src/kit/`) exports composable helpers (`retryUntilGreen`, `requireArtifact`, `mustSucceed`, `setTaskDone`, `openPrPostTeardown`, `folderBacklogContexts`, …).
- **Config rules**: path-resolving recipes require `configUrl: import.meta.url` (derive lump dir via `fileURLToPath` + `lumpPathAndName`, never `path.join(import.meta.url, …)`). Recipes read `agent` directly (never `lumpVariables`) and do not depend on knowing `lumpName` at factory time.
- **Type parameters**: exported recipes, `defineRecipe`, and variable-carrying kit helpers (`retryUntilGreen`, …) preserve `<V, RV>` (`RV extends JsonObject`) with defaults; context-list kit helpers (`folderBacklogContexts`, `ephemeralContextListFn`) take `<V>` only.
- **`backlogItems/` is recipe-specific**: only backlog-style recipes (`backlog`, `featureBacklog`, `abstractionBacklog`) use `backlogItems/`.

### `backlog` & `setTaskDone`
- Generic staged recipe (`stages` + `resolveItem`, receiving concrete `discoveryBranch`). Injects `TASK_NAME`, `TASK`, `BACKLOG_ITEMS_DIR`, `BACKLOG_ITEM_DIR`, `BACKLOG_STAGE`. Reserves `contexts` and `workflow`; supports `backlogItemsDir` override.
- `folderBacklogContexts` flattens `todo/<parent>/tickets/<ticket>/` (parent skipped when `tickets/` exists or `completed/<parent>/tickets/` has items, unless `includeUmbrellaParents: true`). Plain `backlog` requires unique ticket names; `featureBacklog` prefixes `<parent>-<ticket>`.
- `setTaskDone` (`src/kit/setTaskDone/main.ts`, invoked on `completion: 'moveToDone'` even if `succeeded: false`): moves `todo/<item>` → `completed/<item>` and stamps `completedAt` on `desc.yml`. Skips cleanly on missing source/non-umbrella conflict; for umbrella parents, merges recursively into `completed/<parent>/` without overwriting existing destination files.

### `featureBacklog`
- **Config**: requires `configUrl`; optional `implValidateCommand`, `maxAttempts` (default `3`), `primaryDiscoveryBranch` (`dev`), `itemDiscoveryBranchPrefix` (`feature`), `prompts` (`{ context, lumpVariables }` or string; cannot override `completion` or fix prompts), `workflows` (`FeatureBacklogStageWorkflows<V, RV>`). Emits `discoveryBranches: [primary, "${prefix}/*"]` (cannot set `discoveryBranch*` manually).
- **`desc.yml` (`src/recipes/featureBacklog/desc.ts`)**: `name`, `task`, `priority` (lower runs first), optional `dependsOn`, `manual: true` (skips standalone/tickets, not inherited), and `stages` (`req` | `manualReq` | `testPlan` | `testImpl` | `impl` | `directImpl`).
  - Deprecated `workflow` alias warns once (setting both throws); deprecated boolean `manualReq` warns and is ignored.
  - Defaults: omitted → `[manualReq, testImpl, impl]` (tickets inherit parent); `req` + `manualReq` → `manualReq` (warns); `impl` + `directImpl` → `directImpl`; no terminal → `impl`. Exposed as both `STAGES` and `WORKFLOW`.
  - Names must not end in `_req`, `_testPlan`, or `_testImpl`.
- **Stage mechanics (`src/recipes/featureBacklog/resolve.ts`)**:
  - `manualReq`: gate waiting for `requirements.md` (no context). `req`: agent writes `requirements.md`. `impl` requires `requirements.md` unless `req` is in `stages`; `directImpl` does not.
  - `testImpl` (without `testPlan`, must not create `testPlan.md`) writes skipped cases (`it.skip`/`describe.skip`).
  - Discovery split: `primary` scans top-level items excluding `testPlan`/`testImpl` (never tickets); `<prefix>/<key>` scans exact item or umbrella tickets. Context names: `<name>_req` / `_testPlan` / `_testImpl`, then `<name>`. All default `push: true`.
  - Tickets & umbrellas (`item.ts`): parent never runs item stages; ticket `dependsOnContexts` unions parent `dependsOn` + `<parent>-<dep>` sibling refs. After all tickets finish, an umbrella `completion` context depends on parent `dependsOn` + every `<parent>-<ticket>` and merges the parent into `completed/`.

### Kit helpers
- **`retryUntilGreen`** (`src/kit/retryUntilGreen/main.ts`): optional initial `prompt`, runs `check`, prompts `fixPrompt` up to `maxAttempts` (default `3`; `0` = check only); returns `{ succeeded, attempts, lastCheck }`; lets `AbortError` propagate.
- **`requireArtifact`** (`src/kit/requireArtifact/main.ts`): skips prompt if `path` exists; else prompts up to `maxAttempts` (default `2`).
- **`mustSucceed`** (`src/kit/mustSucceed/main.ts`): returns result when `succeeded`, else throws `Error` with `cause` and trailing 2,000 chars of output.
- **Followup kit** (`src/kit/openPr`, `listenPrComments`, `listFollowups`): helpers called inside a lump's `followup`, GitHub via `gh`; semantics in `domain/followup.md`.
- **`openPrPostTeardown`** (`src/kit/openPrPostTeardown/main.ts`): `{ provider: 'github' }` → `postTeardownWorkspaceFn` (opening PRs stays a kit helper, never a CLI feature). Runs `gh` via `execBinary` after push; skips if branch absent on origin or PR exists; logs create failures without failing teardown. Default title uses pushed context names; body lists pushed + `notPushed` messages; `draftOnFailure` (default `true`) drafts only when a pushed context has `succeeded: false`.

### `abstractionFinder` & `abstractionBacklog`
- `abstractionFinder`: requires `configUrl` + implementer `backlogItemsDir` (finder owns no `backlogItems/`). Emits **one** ephemeral context per tick while `todo/` count `< maxPendingAbstractions` (default `5`); optional `scanCommand` runs before `workflow`/prompt.
- `abstractionBacklog`: delegates to `backlog` with single `implementation` stage (`requirements.md` required; optional `workflow` override; default check `maxAttempts = 3`). Items take `name`, `task`, `priority`, optional `dependsOn` only (no `type`).
