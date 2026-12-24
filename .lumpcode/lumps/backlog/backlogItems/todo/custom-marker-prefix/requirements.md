# Requirements: Custom commit marker trailer prefix

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **44** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `custom-commit-message-trailers`, `custom-branch-prefix` |
| **Packages** | `@lumpcode/core` (multi-marker matching in `getContextStatus`, `commitContextChanges` entry 0, custom `followupCommitMarker` keys), `@lumpcode/cli` (primary: `project.json` `markerPrefix`, zero-`zod` `resolveMarkerPrefixes` + `resolveMarkerPrefixesForProject`, leaf status/open-branch/clean/followup callers, docs), `@lumpcode/cli-utils` (updated helper exports + zero-`zod` `originPrimary` `getContextStatus` resolution). `@lumpcode/recipes` and `@lumpcode/dashboard` stay unchanged |

## Problem statement and motivation

After `custom-commit-message-trailers`, status and followup markers sit cleanly in commit footers as `LUMP: <lump> - <context>` and `LUMP-Followup: <lump> - <context>`. Teams that want a vendor-neutral or domain-specific trailer key (such as `Bot-Context:` or `AUTO:`) cannot change the key without breaking history detection, open-branch counting, followup attribution, session sweeping, or `featureBacklog` status checks.

Because marker commits live permanently in git history, `markerPrefix` in committed `.lumpcode/project.json` accepts either a single key (`"AUTO"`) or an ordered list (`["BOT", "AUTO"]`), writes with entry 0, and **always** keeps `'LUMP'` implicitly recognized.

## Goals

- Allow committed `.lumpcode/project.json` to set `markerPrefix` as a single RFC-822 trailer key or an ordered unique list (default `'LUMP'`).
- Always keep `'LUMP'` (and legacy `LUMP followup:`) implicitly recognized for reads even when omitted from `markerPrefix`.
- Derive both status (`<Key>: <lump> - <context>`) and followup (`<Key>-Followup: <lump> - <context>`) trailers from the same key.
- Resolve `markerPrefix` at async leaf owners via one zero-`zod` canonical helper (`resolveMarkerPrefixesForProject({ projectRoot })`) that reads `origin/<primaryBranch>` in dedicated mode (even when invoked from a linked discovery worktree slot such as `featureBacklog`) with disk fallback, eliminating pass-through chains across worker, sweep, and status callers.

## Non-goals

- Customizing the `lump/` work-branch prefix (handled in `custom-branch-prefix`).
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
| `@lumpcode/cli` util | `resolveMarkerPrefixes(config?)` and `resolveMarkerPrefixesForProject({ projectRoot })` | Zero-`zod` canonical owner of `activeMarkerKey` and `recognizedMarkerKeys`, resolving `originPrimary` (via `--git-common-dir` on linked worktrees) with disk fallback. |

### 1. `project.json` schema, source of truth, and canonical owner

```json
// Common single-string form
{ "markerPrefix": "Bot-Context" }

// Multi-rename history form (LUMP still implicitly recognized)
{ "markerPrefix": ["BOT", "AUTO"] }
```

- **Validation**: project-only (rejected in `local.json`); single string matching `/^[A-Za-z][A-Za-z0-9-]*$/` or non-empty unique array of strings matching the same pattern.
- **Canonical owner**: `packages/apps/cli/src/utils/resolveMarkerPrefixes/main.ts` (**zero `zod` imports** and never imported through `../../utils` barrel from `@lumpcode/cli-utils` modules):
  ```ts
  export interface MarkerPrefixes {
    /** Entry 0 (default 'LUMP'). Written on new status and followup trailers. */
    activeMarkerKey: string;
    /** Configured keys plus implicit 'LUMP', deduplicated. */
    recognizedMarkerKeys: readonly string[];
  }
  ```
  - `resolveMarkerPrefixes(config?: { markerPrefix?: string | string[] }): MarkerPrefixes` normalizes defaults and appends implicit `'LUMP'` deduplicated.
  - `lumpCommitPrefixesForLump({ lumpName, markerKeys })` returns `${key}: ${lumpName} - ` for each key.
  - `resolveMarkerPrefixesForProject({ projectRoot }): Promise<MarkerPrefixes>` (**zero `zod`**, plain `fs.readFile` + `JSON.parse` + local `git`):
    1. Locate the main worktree via `git rev-parse --git-common-dir` when `<projectRoot>/.lumpcode/local.json` does not exist (handles linked discovery worktree slots such as `featureBacklog` during `discoverBranch`).
    2. Read `.lumpcode/local.json` and `.lumpcode/project.json` on disk to determine `mode` and effective `primaryBranch` (first exact entry of `primaryBranches`, else `primaryBranch`, else `projectBaseBranch`).
    3. In dedicated mode, try `git show refs/remotes/origin/<primaryBranch>:.lumpcode/project.json` (local, zero network) and parse `markerPrefix`; if unavailable, fall back to disk `project.json`. In shared mode, use disk `project.json`.
    4. Normalize via `resolveMarkerPrefixes` (defaulting cleanly to `'LUMP'` if missing/unreadable).
- Dropping a *custom* key (e.g. `["BOT", "AUTO"]` → `"BOT"`) stops recognizing `AUTO`; `LUMP` remains recognized.

### 2. `@lumpcode/core` multi-marker matching and followup keys

- `GitCommitMessageFn<V>` returns `string | readonly string[]`.
- `commitContextChanges` uses entry 0 when writing a commit.
- `getContextStatus` normalizes `gitCommitMessageFn(...)` to `readonly string[]`, guards `if (markers.length === 0) return 'toDo'`, issues one `git log --remotes=<remote> -F --grep=<m1> --grep=<m2> ...`, and keeps commits matching `markers.some((m) => commitMessageIncludesMarker(entry.message, m))`.
- `followupCommitMarker`:
  - `formatFollowupCommitMessage({ message, lumpName, contextName, markerKey? })`: defaults `markerKey` to `'LUMP'`; guards dedup via `parseFollowupCommitContexts({ message, lumpName, markerKeys: [markerKey, 'LUMP'] })` (so an already-marked custom followup commit is never duplicated); writes `${markerKey}-Followup: <lumpName> - <contextName>`.
  - `parseFollowupCommitContexts({ message, lumpName, markerKeys? })`: defaults to `['LUMP']`; parses `${key}-Followup: <lumpName> - ` for every key in `markerKeys` plus legacy `LUMP followup: <lumpName> - ` when `'LUMP'` is present, deduplicated in order of appearance.

### 3. Leaf owners and direct callers

- **Foundational helpers** (all default to `'LUMP'`, zero `zod` imports):
  - `getGitCommitMessage({ lumpName, contextName, markerKey? })` and `getLumpCommitPrefixForLump({ lumpName, markerKey? })`.
  - `makeGitCommitMessageFnFromLumpName(lumpName, markerKeys?)`: returns a plain `string` when `markerKeys` is omitted or has length 1 (preserving existing callers/tests) and `readonly string[]` when length > 1.
- **Async leaf owners (default via `resolveMarkerPrefixesForProject({ projectRoot })` when omitted — eliminating pass-through chains)**:
  - `getContextStatuses` / `getContextStatus` (`packages/apps/cli/src/utils/getContextStatus/main.ts`, importing directly from `../resolveMarkerPrefixes/main`): covers `sweepSessions`, `followupHost/sweep`, `orchestratorTick`, `createFollowupInput/branch`, dedicated `commands/run` session sweep, and `@lumpcode/recipes`'s `featureBacklog` (even on linked discovery slots) automatically with zero pass-through edits.
  - `countOpenLumpBranches` / `listOpenLumpBranches` (`packages/apps/cli/src/utils/countOpenLumpBranches/main.ts`): resolves `recognizedMarkerKeys` from `executionWorkspacePath` when omitted — covers `lumpExecutionPlanning`, `planIndependentLumpExecution`, `runIndependentLumpExecution`, `orchestratorPlanner` (294/300 lines), `evaluateTooManyOpenBranchesSkip`, and `planLumpFromJsConfig` automatically.
  - `buildContextStatusRecord` (`packages/apps/cli/src/utils/buildContextStatusRecord/main.ts`) and `setContextToFinishedStatus` (`packages/apps/cli/src/utils/setContextToFinishedStatus/main.ts`): resolve when omitted — covers `updateContextStatusRecord`, `runLumpFromJsConfig`, `discoverBranch`, `commands/context-status`, and `commands/lump-status` automatically.
- **Direct callers**:
  - `jsConfigToRunLumpInput`: pass `resolveMarkerPrefixes(localConfig).recognizedMarkerKeys` into `makeGitCommitMessageFnFromLumpName`.
  - `commitSharedRunReview` + `commands/run/main.ts`: pass `activeMarkerKey` for shared-mode `[c]` review commits.
  - `commands/clean/main.ts`: resolve `recognizedMarkerKeys` via `resolveMarkerPrefixesForProject({ projectRoot })` after fetch for `discoverByContext` (keeping ≤ 300 lines).
  - `createCliGit` (`role: 'followup'`), `createFollowupInput` (`main.ts`, `contexts.ts` `ofCommit`), and `followupHost/main.ts`: pass `resolveMarkerPrefixes(resolved)` from `originPrimary` config into `createCliGit` (`activeMarkerKey`) and `followupContexts` (`recognizedMarkerKeys`).
- Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/core`)**: `getContextStatus` multi-marker match + empty-array `'toDo'` guard; `followupCommitMarker` custom `markerKey` formatting, dedup on already-marked custom followup commits, and multi-key parsing.
- **Unit (`@lumpcode/cli`)**:
  - `readProjectLocalConfig/unit.test.ts`: valid string & array `markerPrefix`, invalid RFC-822 keys, empty array, duplicates, `local.json` rejection.
  - `resolveMarkerPrefixes/unit.test.ts` (including `resolveMarkerPrefixesForProject` `originPrimary` preference, `--git-common-dir` from a linked worktree, and disk fallback), `makeGitCommitMessageFnFromLumpName/unit.test.ts`, `getContextStatus/unit.test.ts`, `countOpenLumpBranches/unit.test.ts`, `buildContextStatusRecord/unit.test.ts`, `setContextToFinishedStatus/unit.test.ts`, `commands/clean/unit.test.ts`.
  - `npm run check-types` verifies `ResolvedProjectLocalConfig.types.test.ts` parity.
- **Integration (`@lumpcode/cli`)**:
  - `runLumpFromJsConfig/customMarkerPrefix.integration.test.ts`: repo with existing `LUMP:` commits on `main`, sets `"markerPrefix": "AUTO"` on `origin/main`, verifies new commits carry `AUTO: <lump> - <ctx>`, old `LUMP:` contexts stay `finished` (including via plain `getContextStatus` called from a linked worktree whose disk `project.json` predates `"AUTO"`), `countOpenLumpBranches` & `clean` recognize both, and secondary migration `["BOT", "AUTO"]` → `"BOT"` drops `AUTO` while keeping `LUMP`.
  - `createFollowupInput/testing/contexts.integration.test.ts`: custom `<Key>-Followup:` writing and `ofCommit` resolution across custom keys, `LUMP:`, and legacy `LUMP followup:`.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Dedicated/worker run E2E with committed `"markerPrefix": "AUTO"` in `project.json`.

## Docs updates

- `packages/apps/cli/DOCS/config/project.md`: document `markerPrefix` (string or ordered list, RFC-822 token rules, read from `origin/<primaryBranch>` in dedicated/worker runs, implicit `LUMP` recognition).
- `packages/apps/cli/DOCS/start/terms.md`: note that the marker trailer key defaults to `LUMP` and follows `project.json` `markerPrefix`.

## Acceptance criteria

- Setting `"markerPrefix": "AUTO"` in `project.json` on `origin/<primaryBranch>` causes new commits to carry `AUTO: <lump> - <context>` and followup commits to carry `AUTO-Followup: <lump> - <context>`.
- Existing `LUMP:` commits remain recognized across `getContextStatus` (including `@lumpcode/cli-utils` callers on linked discovery worktrees), `countOpenLumpBranches`, `contexts.ofCommit`, `branch.isClosed()`, `sweepClosedFollowups`, and `sweepSessions` even when `'LUMP'` is omitted from `markerPrefix`.
- Setting `"markerPrefix": ["BOT", "AUTO"]` keeps `AUTO:` recognized alongside `BOT:` and `LUMP:`; changing it to `"BOT"` stops recognizing `AUTO:` while keeping `LUMP:` recognized.
- `project.json` rejects invalid RFC-822 keys, empty/duplicate arrays, and `local.json` overrides.
- `@lumpcode/cli-utils` stays completely `zod`-free.
- `npm run lint`, `npm run check-types`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
