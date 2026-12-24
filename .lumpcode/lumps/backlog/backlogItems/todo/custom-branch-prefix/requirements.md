# Requirements: Custom work-branch prefix

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **42** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (primary: `project.json` `branchPrefix`, validation, canonical resolver, branch/worktree/cleanup/worker/command callers, docs), `@lumpcode/recipes` (`openPr` optional `branchPrefix`). `@lumpcode/core` and `@lumpcode/dashboard` stay unchanged |

## Problem statement and motivation

When Lumpcode authors a large share of a repository's PRs, every work branch starts with `lump/`. Teams wanting a vendor-neutral dedicated namespace (such as `auto/` or `bot/`) cannot override `lump/` without breaking open-branch counting, worktree paths, `clean`, `pruneLocalBranches`, and followup teardown.

Because work branches are ephemeral (merged or cleaned up), a single `branchPrefix` string in committed `.lumpcode/project.json` keeps branch naming, `ls-remote` globs, and cleanup fast and simple without maintaining multiple branch prefixes.

## Goals

- Allow committed `.lumpcode/project.json` to configure a single dedicated `branchPrefix` string (default `'lump/'`).
- Validate `branchPrefix` against git refname segment rules and reject any namespace overlap or Git ref D/F collision with `primaryBranch`, `projectBaseBranch`, or `primaryBranches` (exact names or globs) on both standalone `project.json` and merged `project.json` + `local.json`.
- Read `branchPrefix` from `origin/<primaryBranch>` in dedicated mode and worker processes (with disk fallback when `origin/<primaryBranch>:.lumpcode/project.json` is absent, and from disk in shared mode), matching existing `project.json` semantics.
- Resolve `branchPrefix` automatically at async leaf owners (`removeExecutionWorktree`, `pruneLocalBranches`, `buildContextStatusRecord`, `planIndependentLumpExecution`) instead of threading pass-through parameters through intermediate callers.

## Non-goals

- Supporting multiple simultaneous branch prefixes or keeping old `lump/*` branches recognized after changing `branchPrefix` (operators merge or run `lumpcode clean` before changing `branchPrefix`).
- Customizing the `LUMP:` commit marker prefix (handled separately in `custom-marker-prefix`).
- Per-lump `branchPrefix` or shared-human prefixes (`feat/<context>`).
- Overriding `branchPrefix` in `local.json`.
- Touching `@lumpcode/core` (the engine already receives `branchFn` from the CLI).

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/cli` `project.json` | `branchPrefix?: string` | Single dedicated work-branch namespace (default `'lump/'`). |
| `@lumpcode/cli` util | `resolveBranchPrefix(config?)` and `resolveBranchPrefixForProject({ projectRoot })` | Single canonical owner returning effective `branchPrefix` from config or from `projectRoot` (`originPrimary` with disk fallback, else `'lump/'`). |
| `@lumpcode/recipes` `OpenPrInput` | `branchPrefix?: string` | Lets `openPr` infer `lumpName` from non-`lump/` work branches when `lumpName` is omitted. |

### 1. `project.json` schema, source of truth, and validation

```json
// .lumpcode/project.json (project-only; rejected in local.json)
{
  "branchPrefix": "auto/"
}
```

- **Source of truth**:
  - Dedicated mode and all worker processes read `project.json` from `origin/<primaryBranch>` via `readProjectLocalConfig({ projectJsonSource: 'originPrimary' })`.
  - Async project-root helpers (`resolveBranchPrefixForProject({ projectRoot })`) and dedicated `commands/clean` try `originPrimary` first and fall back to disk `.lumpcode/project.json` when `origin/<primaryBranch>:.lumpcode/project.json` does not exist (matching `runWorkerSupervisor` and `followupHost`), defaulting to `'lump/'`.
  - Shared mode reads `.lumpcode/project.json` from disk.
- **Format validation**:
  - Must end with `/`; splitting on `/` (dropping the trailing empty segment) must yield 1+ non-empty segments.
  - Each segment must match `/^[A-Za-z0-9._-]+$/`, must not be `.` or `..`, must not contain `..`, must not start with `.` or `-`, and must not end with `.` or `.lock` (rejects `../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`, `@{`, whitespace, globs).
- **Exact primary-pattern overlap & Git ref D/F collision validation**:
  - Runs on **both** `projectJsonConfigSchema` and `resolvedProjectLocalConfigSchema` (so `project.json` `branchPrefix` vs `local.json` `primaryBranch`/`primaryBranches` is caught).
  - Effective prefix `prefix = value.branchPrefix ?? 'lump/'`, split (minus trailing `/`) into segments `bSegs`.
  - Collects every primary source (`primaryBranch`, `projectBaseBranch`, `...(primaryBranches ?? [])`).
  - For each entry split into `/`-segments `pSegs`: **reject if** for every `i < Math.min(pSegs.length, bSegs.length)`, `branchMatchesGitGlob({ pattern: pSegs[i], branch: bSegs[i] })` is `true`.
    - Catches primary-inside-prefix (`auto/main`, `auto/*`, `feat*/bar` with `feature/`), prefix-inside-primary Git D/F conflicts (`main` with `main/`, `feature/*` with `feature/bot/`, `*` with `auto/`), while allowing disjoint sibling namespaces (`release/v1/*` with `release/bot/`).

### 2. Canonical owner and choke-point wiring

- Canonical owner: `packages/apps/cli/src/utils/resolveBranchPrefix/main.ts`:
  - `resolveBranchPrefix(config?: { branchPrefix?: string }): string` returns `config?.branchPrefix ?? LUMP_BRANCH_PREFIX`.
  - `resolveBranchPrefixForProject({ projectRoot }): Promise<string>` reads `originPrimary` (in dedicated mode, falling back to disk `project.json` when absent) or disk (in shared mode), returning `'lump/'` on any missing/unreadable config. Runs local `git show` only (zero network) and is called *before* acquiring `withGitCommonDirLock`.
- Async leaf owners (resolve via `resolveBranchPrefixForProject({ projectRoot })` when `branchPrefix` is omitted — eliminating pass-through plumbing in all their callers):
  - `removeExecutionWorktree` (`packages/apps/cli/src/utils/executionWorktree/main.ts`) and `pruneLocalBranches` (`packages/apps/cli/src/utils/pruneLocalBranches/main.ts`): covers `cancel --force`, `followup-close`, `followupHost`, `followupWorktree`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `claimExecutionWorktreePath`, `cleanupWorkerLeftovers`, `runWorkerSupervisor`, `orchestratorDispatcher`, and `recoverExecutionOrphans` automatically.
  - `buildContextStatusRecord` (`packages/apps/cli/src/utils/buildContextStatusRecord/main.ts`): resolves after `refreshRemoteTrackingRefs` when omitted, eliminating pass-throughs in `updateContextStatusRecord`, `runLumpFromJsConfig`, `commands/context-status`, and `commands/lump-status`. (`discoverBranch` still passes `branchPrefix: resolveBranchPrefix(resolved)` explicitly because `inspectBranch` passes `projectRoot: slot.data.path`, a discovery slot without `local.json`.)
  - `planIndependentLumpExecution` (`packages/apps/cli/src/utils/planIndependentLumpExecution/main.ts`): resolves `branchPrefix` once via `resolveBranchPrefixForProject({ projectRoot })` for `readReservations`, `listLumpRemoteHeads`, and `openLumpBranches`, eliminating pass-through in `runIndependentLumpExecution`.
- Worktree path simplification:
  - `makeLumpWorkspaceFns/main.ts` and `branchWorkspacePath/main.ts` call `executionWorktreePath({ projectRoot, branch: branchName })` directly (just as `runExecutor` already does) instead of `lumpWorktreePath`, eliminating `branchPrefix` pass-throughs in `makeLumpWorkspaceFns`, `branchWorkspacePath`, `withWorkspaceLockHooks`, and `runLumpFromJsConfig`.
- Foundational branch helpers (all default `branchPrefix = LUMP_BRANCH_PREFIX` = `'lump/'`):
  - `lumpBranchName({ lumpName, branchSuffix, branchPrefix? })` → `<branchPrefix><lumpName>/<branchSuffix>`.
  - `lumpBranchGlob({ lumpName?, branchPrefix? })` → `<branchPrefix><lumpName>/*` or `<branchPrefix>*`.
  - `lumpWorktreePath({ executionWorkspacePath, branchName, branchPrefix? })`.
  - `isNonLumpRemoteTrackingRef(refShortName, branchPrefix?)` and `isReachableFromNonLumpRemoteHead({ cwd, commitHash, branchPrefix? })`.
- Remaining direct callers:
  - `countOpenLumpBranches` / `listOpenLumpBranches`, `jsConfigToRunLumpInput` (widen `localConfig` to `LocalConfig | ResolvedProjectLocalConfig`) + `jsConfigToRunLumpInput/helpers.ts` (`makeBranchFn`), `evaluateTooManyOpenBranchesSkip` (accept `localConfig` instead of `mode` so `planLumpFromJsConfig/main.ts` at 298/300 lines needs 0 net lines), `discoverBranch` (`inspectBranch`), `commands/clean` (uses `resolveBranchPrefixForProject` after fetch), `commands/transcript`, `lumpExecutionPlanning` (`readReservations`, `listLumpRemoteHeads`, `openLumpBranches`), `orchestratorPlanner` (passes `resolveBranchPrefix(ctx.localConfig)` to `readReservations` and `openLumpBranches`), `runExecutor` (passes `branchPrefix: resolved.branchPrefix` inline to `lumpBranchName`, 0 net lines at 299/300), `readWorkerStatus` (pick `branchPrefix` on `localConfig`) + `commands/worker-status` & `commands/dashboard` (resolve `branchPrefix` via `resolveBranchPrefixForProject({ projectRoot })` so displayed branch names match `origin/<primaryBranch>`).
- `@lumpcode/recipes` `openPr`:
  - Add optional `branchPrefix?: string` (default `'lump/'`) to `OpenPrInput` for `lumpNameFromBranch`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`).

## Testing strategy

- **Unit (`@lumpcode/cli`)**:
  - `readProjectLocalConfig/unit.test.ts`: valid `branchPrefix`, invalid segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`, missing trailing `/`), `local.json` rejection, and segment-overlap / Git D/F collision checks (`main` + `main/`, `feature/*` + `feature/bot/`, `feat*/bar` + `feature/`, `auto/*` + `auto/`, allowing `release/v1/*` + `release/bot/`) on both standalone `project.json` and merged config.
  - `resolveBranchPrefix/unit.test.ts` (including `resolveBranchPrefixForProject` `originPrimary` preference and disk fallback), `lumpBranchName/unit.test.ts`, `lumpBranchGlob/unit.test.ts`, `getLumpWorktreePath/unit.test.ts`, `isReachableFromNonLumpRemoteHead/unit.test.ts`, `countOpenLumpBranches/unit.test.ts`, `commands/clean/unit.test.ts`.
  - `npm run check-types` verifies `ResolvedProjectLocalConfig.types.test.ts` parity.
- **Integration (`@lumpcode/cli` & `@lumpcode/recipes`)**:
  - `runLumpFromJsConfig/customBranchPrefix.integration.test.ts`: dedicated run + `lump-plan --plan` + `clean` + `removeExecutionWorktree` (auto-resolving via `resolveBranchPrefixForProject`) with `"branchPrefix": "auto/"`, verifying `auto/<lump>/<ctx>` branch creation, open-branch counting, local branch removal, and preservation of `feature/*` branches.
  - `pruneLocalBranches/integration.test.ts`: prunes unreferenced `auto/*` branches (explicit and auto-resolved from `project.json`) and spares non-lump branches.
  - `packages/recipes/src/kit/openPr/integration.test.ts`: infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Worker / dedicated run E2E with committed `"branchPrefix": "auto/"` in `project.json`.

## Docs updates

- `packages/apps/cli/DOCS/config/project.md`: document `branchPrefix` (single dedicated namespace, validation & non-overlap rules, read from `origin/<primaryBranch>` in dedicated/worker runs, merge or clean open branches before changing).
- `packages/apps/cli/DOCS/start/terms.md`: note that work branches default to `lump/` and follow `project.json` `branchPrefix`.
- `packages/apps/cli/DOCS/reference/commands.md`: note that `clean` scopes to configured `branchPrefix`.

## Acceptance criteria

- Setting `"branchPrefix": "auto/"` in `project.json` on `origin/<primaryBranch>` causes dedicated runs, `lump-plan --plan`, worker runs, `worker-status`, and `dashboard` to use `auto/<lump>/<suffix>` branches.
- `countOpenLumpBranches`, `clean` (reading `originPrimary` with disk fallback in dedicated mode), `pruneLocalBranches`, and `removeExecutionWorktree` (across `cancel --force`, `followup-close`, `followupHost`, orphan recovery, and supervisor cleanup) operate on `auto/*` and never delete `main`, `dev`, or `feature/*`.
- `project.json` rejects invalid `branchPrefix` segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`), `local.json` overrides, and any namespace overlap or Git D/F conflict with `primaryBranch`, `projectBaseBranch`, or `primaryBranches` (`main` + `main/`, `feature/*` + `feature/bot/`, `feat*/bar` + `feature/`, `auto/*` + `auto/`).
- `openPr` infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- No CLI module outside `resolveBranchPrefix` and `consts.ts` hardcodes `'lump/'` for branch prefix matching or formatting.
- `npm run lint`, `npm run check-types`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
