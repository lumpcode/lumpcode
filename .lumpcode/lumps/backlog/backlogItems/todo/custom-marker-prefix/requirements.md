# Requirements: Custom commit marker trailer prefix

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **44** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `custom-commit-message-trailers` |
| **Packages** | `@lumpcode/core` (multi-marker matching in `getContextStatus`, `commitContextChanges` entry 0, custom `followupCommitMarker` keys), `@lumpcode/cli` (primary: `project.json` `markerPrefix`, zero-`zod` `resolveMarkerPrefixes`, status/run/clean/followup/session-sweep callers, docs), `@lumpcode/cli-utils` (updated helper exports + plain-fs `getContextStatus` fallback; zero `zod`). `@lumpcode/recipes` and `@lumpcode/dashboard` stay unchanged |

## Problem statement and motivation

After `custom-commit-message-trailers`, status and followup markers sit cleanly in commit footers as `LUMP: <lump> - <context>` and `LUMP-Followup: <lump> - <context>`. Teams that want a vendor-neutral or domain-specific trailer key (such as `Bot-Context:` or `AUTO:`) cannot change the key without breaking history detection, open-branch counting, followup attribution, or `featureBacklog` status checks.

Because marker commits live permanently in git history, `markerPrefix` in committed `.lumpcode/project.json` accepts either a single key (`"AUTO"`) or an ordered list (`["BOT", "AUTO"]`), writes with entry 0, and **always** keeps `'LUMP'` implicitly recognized.

## Goals

- Allow committed `.lumpcode/project.json` to set `markerPrefix` as a single RFC-822 trailer key or an ordered unique list (default `'LUMP'`).
- Always keep `'LUMP'` (and legacy `LUMP followup:`) implicitly recognized for reads even when omitted from `markerPrefix`.
- Derive both status (`<Key>: <lump> - <context>`) and followup (`<Key>-Followup: <lump> - <context>`) trailers from the same key.
- Read `markerPrefix` from `origin/<primaryBranch>` in dedicated mode and workers, from disk in shared mode, and via a zero-`zod` plain-fs fallback in `@lumpcode/cli-utils` `getContextStatus` so external callers (such as `@lumpcode/recipes` `featureBacklog`) recognize custom markers automatically.

## Non-goals

- Customizing the `lump/` work-branch prefix (handled separately in `custom-branch-prefix`).
- Overriding `markerPrefix` in `local.json`.
- Non-trailer marker syntax (such as `[bot] ...`); keys must be valid RFC-822 trailer tokens.
- Rewriting past git commits when `markerPrefix` changes.

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/cli` `project.json` | `markerPrefix?: string \| string[]` | Single RFC-822 trailer key or ordered unique list; entry 0 is written, all entries (+ implicit `'LUMP'`) are recognized. |
| `@lumpcode/core` `GitCommitMessageFn` | Return `string \| readonly string[]` | Lets `getContextStatus` match all recognized marker keys in one `git log` call while `commitContextChanges` writes entry 0. |
| `@lumpcode/core` `followupCommitMarker` | Optional `markerKey` / `markerKeys` | Formats `<Key>-Followup:` and parses all recognized keys plus legacy `LUMP followup:`. |
| `@lumpcode/cli` util | `resolveMarkerPrefixes(config?)` | Zero-`zod` canonical owner of `activeMarkerKey` and `recognizedMarkerKeys`. |

### 1. `project.json` schema, source of truth, and canonical owner

```json
// Common single-string form
{ "markerPrefix": "Bot-Context" }

// Multi-rename history form (LUMP still implicitly recognized)
{ "markerPrefix": ["BOT", "AUTO"] }
```

- **Source of truth**: `origin/<primaryBranch>` (`readProjectLocalConfig({ projectJsonSource: 'originPrimary' })`) in dedicated mode and workers; disk in shared mode; plain-fs read of `<projectRoot>/.lumpcode/project.json` when `@lumpcode/cli-utils` `getContextStatus` is called without explicit `markerKeys`.
- **Validation**: project-only (rejected in `local.json`); single string matching `/^[A-Za-z][A-Za-z0-9-]*$/` or non-empty unique array of strings matching the same pattern.
- **Canonical owner**: `packages/apps/cli/src/utils/resolveMarkerPrefixes/main.ts` (**zero `zod` imports**):
  ```ts
  export interface MarkerPrefixes {
    /** Entry 0 (default 'LUMP'). Written on new status and followup trailers. */
    activeMarkerKey: string;
    /** Configured keys plus implicit 'LUMP', deduplicated. */
    recognizedMarkerKeys: readonly string[];
  }
  ```
  Plus `lumpCommitPrefixesForLump({ lumpName, markerKeys })` returning `${key}: ${lumpName} - ` for each key.
- Dropping a *custom* key (e.g. `["BOT", "AUTO"]` → `"BOT"`) stops recognizing `AUTO`; `LUMP` remains recognized.

### 2. `@lumpcode/core` multi-marker matching and followup keys

- `GitCommitMessageFn<V>` returns `string | readonly string[]`.
- `commitContextChanges` uses entry 0 when writing a commit.
- `getContextStatus` normalizes `gitCommitMessageFn(...)` to `readonly string[]`, guards `if (markers.length === 0) return 'toDo'`, issues one `git log --remotes=<remote> -F --grep=<m1> --grep=<m2> ...`, and keeps commits matching `markers.some((m) => commitMessageIncludesMarker(entry.message, m))`.
- `followupCommitMarker`:
  - `formatFollowupCommitMessage({ message, lumpName, contextName, markerKey? })`: defaults to `'LUMP'`; writes `${markerKey}-Followup: <lumpName> - <contextName>`.
  - `parseFollowupCommitContexts({ message, lumpName, markerKeys? })`: defaults to `['LUMP']`; parses `${key}-Followup: <lumpName> - ` for every key in `markerKeys` plus legacy `LUMP followup: <lumpName> - ` when `'LUMP'` is present, deduplicated in order of appearance.

### 3. CLI, worker, followup, and `@lumpcode/cli-utils` wiring

- **Foundational helpers** (all default to `'LUMP'`, zero `zod` imports):
  - `getGitCommitMessage({ lumpName, contextName, markerKey? })` and `getLumpCommitPrefixForLump({ lumpName, markerKey? })`.
  - `makeGitCommitMessageFnFromLumpName(lumpName, markerKeys?)`: returns a plain `string` when `markerKeys` is omitted or has length 1 (preserving existing callers/tests) and `readonly string[]` when length > 1.
  - `getContextStatuses` / `getContextStatus`: accept optional `markerKeys?: readonly string[]`; when omitted, read `<projectRoot>/.lumpcode/project.json` via plain `fs.readFile` + `JSON.parse` + `resolveMarkerPrefixes` (falling back to `['LUMP']` if missing/invalid) so `@lumpcode/recipes` `featureBacklog` recognizes custom markers automatically.
- **Status, open-branch, run, and inspect callers**:
  - `countOpenLumpBranches` / `listOpenLumpBranches`, `buildContextStatusRecord` / `updateContextStatusRecord`, `setContextToFinishedStatus`, `commitSharedRunReview`, `jsConfigToRunLumpInput` (widen `localConfig` if needed to accept `ResolvedProjectLocalConfig`, passing `recognizedMarkerKeys` into `makeGitCommitMessageFnFromLumpName`), `runLumpFromJsConfig` (`updateContextStatusRecord`), `planLumpFromJsConfig` (`evaluateTooManyOpenBranchesSkip`), `discoverBranch` (`inspectBranch`), `commands/run`, `commands/clean` (in dedicated mode after fetch, try `originPrimary` and fall back to disk `project.json` when absent on `origin/<primaryBranch>`, matching `runWorkerSupervisor` and `followupHost`), `commands/context-status`, `commands/lump-status`, `lumpExecutionPlanning`, `planIndependentLumpExecution`, `runIndependentLumpExecution`, `orchestratorPlanner` (reads `resolveMarkerPrefixes(ctx.localConfig)` directly; `runOrchestrator` already passes `localConfig` to both planner and tick and needs no change).
- **Followup and session-sweep callers**:
  - `createCliGit` (`activeMarkerKey`), `createFollowupInput` (`main.ts`, `contexts.ts` `ofCommit`, `branch.ts` `isClosed`), `followupHost/main.ts`, `followupHost/sweep.ts` (`sweepClosedFollowups`), `orchestratorTick/main.ts`, `sweepSessions/main.ts`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/core`)**: `getContextStatus` multi-marker match + empty-array `'toDo'` guard; `followupCommitMarker` custom `markerKey` and multi-key parsing.
- **Unit (`@lumpcode/cli`)**:
  - `readProjectLocalConfig/unit.test.ts`: valid string & array `markerPrefix`, invalid RFC-822 keys, empty array, duplicates, `local.json` rejection.
  - `resolveMarkerPrefixes/unit.test.ts`, `makeGitCommitMessageFnFromLumpName/unit.test.ts`, `getContextStatus/unit.test.ts` (plain-fs fallback + explicit `markerKeys`), `countOpenLumpBranches/unit.test.ts`, `buildContextStatusRecord/unit.test.ts`, `setContextToFinishedStatus/unit.test.ts`, `commands/clean/unit.test.ts`.
  - `npm run check-types` verifies `ResolvedProjectLocalConfig.types.test.ts` parity.
- **Integration (`@lumpcode/cli`)**:
  - `runLumpFromJsConfig/customMarkerPrefix.integration.test.ts`: repo with existing `LUMP:` commits on `main`, sets `"markerPrefix": "AUTO"`, verifies new commits carry `AUTO: <lump> - <ctx>`, old `LUMP:` contexts stay `finished` (including via plain `getContextStatus` without `markerKeys`), and secondary migration `["BOT", "AUTO"]` → `"BOT"` drops `AUTO` while keeping `LUMP`.
  - `createFollowupInput/testing/contexts.integration.test.ts`: custom `<Key>-Followup:` writing and `ofCommit` resolution across custom keys, `LUMP:`, and legacy `LUMP followup:`.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Dedicated/worker run E2E with committed `"markerPrefix": "AUTO"` in `project.json`.

## Docs updates

- `packages/apps/cli/DOCS/config/project.md`: document `markerPrefix` (string or ordered list, RFC-822 token rules, read from `origin/<primaryBranch>` in dedicated/worker runs, implicit `LUMP` recognition).
- `packages/apps/cli/DOCS/start/terms.md`: note that the marker trailer key defaults to `LUMP` and follows `project.json` `markerPrefix`.

## Acceptance criteria

- Setting `"markerPrefix": "AUTO"` in `project.json` on `origin/<primaryBranch>` causes new commits to carry `AUTO: <lump> - <context>` and followup commits to carry `AUTO-Followup: <lump> - <context>`.
- Existing `LUMP:` commits remain recognized across `getContextStatus` (including `@lumpcode/cli-utils` callers without explicit `markerKeys`), `countOpenLumpBranches`, `contexts.ofCommit`, `branch.isClosed()`, `sweepClosedFollowups`, and `sweepSessions` even when `'LUMP'` is omitted from `markerPrefix`.
- Setting `"markerPrefix": ["BOT", "AUTO"]` keeps `AUTO:` recognized alongside `BOT:` and `LUMP:`; changing it to `"BOT"` stops recognizing `AUTO:` while keeping `LUMP:` recognized.
- `project.json` rejects invalid RFC-822 keys, empty/duplicate arrays, and `local.json` overrides.
- `npm run lint`, `npm run check-types`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
