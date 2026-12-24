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
- Validate `branchPrefix` against git refname segment rules and reject collisions with `primaryBranch`, `projectBaseBranch`, and `primaryBranches` (including globs) on both standalone `project.json` and merged `project.json` + `local.json`.
- Read `branchPrefix` from `origin/<primaryBranch>` in dedicated mode and worker processes (with disk fallback when `origin/<primaryBranch>:.lumpcode/project.json` is absent, and from disk in shared mode), matching existing `project.json` semantics.
- Resolve `branchPrefix` automatically at the async cleanup leaves (`removeExecutionWorktree` and `pruneLocalBranches`) so every cleanup caller (`cancel`, `followup-close`, `followupHost`, supervisor, orchestrator dispatcher, orphan recovery) works without threading pass-through arguments.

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
  - Cleanup helpers (`resolveBranchPrefixForProject({ projectRoot })`) and dedicated `commands/clean` try `originPrimary` first and fall back to disk `.lumpcode/project.json` when `origin/<primaryBranch>:.lumpcode/project.json` does not exist (matching `runWorkerSupervisor` and `followupHost`), defaulting to `'lump/'`.
  - Shared mode reads `.lumpcode/project.json` from disk.
- **Format validation**:
  - Must end with `/`; splitting on `/` (dropping the trailing empty segment) must yield 1+ non-empty segments.
  - Each segment must match `/^[A-Za-z0-9._-]+$/`, must not be `.` or `..`, must not contain `..`, must not start with `.` or `-`, and must not end with `.` or `.lock` (rejects `../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`, `@{`, whitespace, globs).
- **Primary-branch collision validation**:
  - Runs on **both** `projectJsonConfigSchema` and `resolvedProjectLocalConfigSchema` (so `project.json` `branchPrefix` vs `local.json` `primaryBranch`/`primaryBranches` is caught).
  - Effective prefix `prefix = value.branchPrefix ?? 'lump/'`.
  - Collects `primaryBranch`, `projectBaseBranch`, and every `primaryBranches` entry.
  - Rejects if any entry satisfies `entry.startsWith(prefix) || branchMatchesGitGlob({ pattern: entry, branch: `${prefix}a` }) || branchMatchesGitGlob({ pattern: entry, branch: `${prefix}a/b` })` (catching exact names like `auto/main` and globs like `auto/*`, `auto/*/*`, `*/*`).

### 2. Canonical owner and branch/worktree/cleanup wiring

- Canonical owner: `packages/apps/cli/src/utils/resolveBranchPrefix/main.ts`:
  - `resolveBranchPrefix(config?: { branchPrefix?: string }): string` returns `config?.branchPrefix ?? LUMP_BRANCH_PREFIX`.
  - `resolveBranchPrefixForProject({ projectRoot }): Promise<string>` reads `originPrimary` (in dedicated mode, falling back to disk `project.json` when absent) or disk (in shared mode), returning `'lump/'` on any missing/unreadable config. Runs local `git show` only (zero network) and is called *before* acquiring `withGitCommonDirLock`.
- Cleanup leaves (automatic for all callers):
  - `removeExecutionWorktree` (`packages/apps/cli/src/utils/executionWorktree/main.ts`) and `pruneLocalBranches` (`packages/apps/cli/src/utils/pruneLocalBranches/main.ts`) accept optional `branchPrefix?: string` and default to `await resolveBranchPrefixForProject({ projectRoot })` before acquiring the git lock. Every caller (`cancel --force`, `followup-close`, `followupHost`, `followupWorktree`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `claimExecutionWorktreePath`, `cleanupWorkerLeftovers`, `runWorkerSupervisor`, `orchestratorDispatcher`, `recoverExecutionOrphans`) gets custom-prefix branch deletion automatically with zero pass-through changes.
- Foundational branch helpers (all default `branchPrefix = LUMP_BRANCH_PREFIX` = `'lump/'`):
  - `lumpBranchName({ lumpName, branchSuffix, branchPrefix? })` → `<branchPrefix><lumpName>/<branchSuffix>`.
  - `lumpBranchGlob({ lumpName?, branchPrefix? })` → `<branchPrefix><lumpName>/*` or `<branchPrefix>*`.
  - `lumpWorktreePath({ executionWorkspacePath, branchName, branchPrefix? })`.
  - `isNonLumpRemoteTrackingRef(refShortName, branchPrefix?)` and `isReachableFromNonLumpRemoteHead({ cwd, commitHash, branchPrefix? })`.
- Run, plan, status, worker branch naming, and CLI commands:
  - `countOpenLumpBranches` / `listOpenLumpBranches`, `buildContextStatusRecord` / `updateContextStatusRecord`, `makeLumpWorkspaceFns`, `branchWorkspacePath`, `jsConfigToRunLumpInput` (widen `localConfig` to `LocalConfig | ResolvedProjectLocalConfig`) + `jsConfigToRunLumpInput/helpers.ts` (`makeBranchFn`), `runLumpFromJsConfig` (`main.ts`, `withWorkspaceLockHooks.ts`, `evaluateTooManyOpenBranchesSkip.ts`), `planLumpFromJsConfig`, `discoverBranch` (`inspectBranch`).
  - `commands/clean/main.ts`: resolves `branchPrefix` via `resolveBranchPrefixForProject({ projectRoot })` after `refreshRemoteTrackingRefs` (keeping existing disk-only `commands/clean/unit.test.ts` fixtures working while honoring `originPrimary` when committed); discovers and deletes `<branchPrefix>*` branches, never touching non-lump branches.
  - `commands/context-status/main.ts`, `commands/lump-status/main.ts`, `commands/transcript/main.ts`.
  - `lumpExecutionPlanning` (`readReservations`, `listLumpRemoteHeads`, `openLumpBranches`), `planIndependentLumpExecution`, `runIndependentLumpExecution`, `orchestratorPlanner` (uses `resolveBranchPrefix(ctx.localConfig)` for `readReservations` and `openLumpBranches`), `runExecutor` (`lumpBranchName` only), `readWorkerStatus` (pick `branchPrefix` on `localConfig`).
- `@lumpcode/recipes` `openPr`:
  - Add optional `branchPrefix?: string` (default `'lump/'`) to `OpenPrInput` for `lumpNameFromBranch`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`); watch `runExecutor/main.ts` (299), `planLumpFromJsConfig/main.ts` (298), `orchestratorPlanner/main.ts` (294), `discoverBranch/main.ts` (292), and `commands/clean/main.ts` (279).

## Testing strategy

- **Unit (`@lumpcode/cli`)**:
  - `readProjectLocalConfig/unit.test.ts`: valid `branchPrefix`, invalid segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`, missing trailing `/`), `local.json` rejection, primary-branch and glob collision checks on both standalone `project.json` and merged config.
  - `resolveBranchPrefix/unit.test.ts` (including `resolveBranchPrefixForProject` `originPrimary` preference and disk fallback), `lumpBranchName/unit.test.ts`, `lumpBranchGlob/unit.test.ts`, `getLumpWorktreePath/unit.test.ts`, `isReachableFromNonLumpRemoteHead/unit.test.ts`, `countOpenLumpBranches/unit.test.ts`, `commands/clean/unit.test.ts`.
  - `npm run check-types` verifies `ResolvedProjectLocalConfig.types.test.ts` parity.
- **Integration (`@lumpcode/cli` & `@lumpcode/recipes`)**:
  - `runLumpFromJsConfig/customBranchPrefix.integration.test.ts`: dedicated run + `lump-plan --plan` + `clean` + `removeExecutionWorktree` (defaulting via `resolveBranchPrefixForProject`) with `"branchPrefix": "auto/"`, verifying `auto/<lump>/<ctx>` branch creation, open-branch counting, local branch removal, and preservation of `feature/*` branches.
  - `pruneLocalBranches/integration.test.ts`: prunes unreferenced `auto/*` branches (both with explicit `branchPrefix` and defaulted via `resolveBranchPrefixForProject`) and spares non-lump branches.
  - `packages/recipes/src/kit/openPr/integration.test.ts`: infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Worker / dedicated run E2E with committed `"branchPrefix": "auto/"` in `project.json`.

## Docs updates

- `packages/apps/cli/DOCS/config/project.md`: document `branchPrefix` (single dedicated namespace, validation rules, read from `origin/<primaryBranch>` in dedicated/worker runs, merge or clean open branches before changing).
- `packages/apps/cli/DOCS/start/terms.md`: note that work branches default to `lump/` and follow `project.json` `branchPrefix`.
- `packages/apps/cli/DOCS/reference/commands.md`: note that `clean` scopes to configured `branchPrefix`.

## Acceptance criteria

- Setting `"branchPrefix": "auto/"` in `project.json` on `origin/<primaryBranch>` causes dedicated runs, `lump-plan --plan`, worker runs, and `readWorkerStatus` to use `auto/<lump>/<suffix>` branches without throwing in `lumpWorktreePath`.
- `countOpenLumpBranches`, `clean` (reading `originPrimary` with disk fallback in dedicated mode), `pruneLocalBranches`, and `removeExecutionWorktree` (across `cancel --force`, `followup-close`, `followupHost`, orphan recovery, and supervisor cleanup) operate on `auto/*` and never delete `main`, `dev`, or `feature/*`.
- `project.json` rejects invalid `branchPrefix` segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`), `local.json` overrides, and collisions with `primaryBranch`, `projectBaseBranch`, or `primaryBranches` (including globs such as `auto/*`).
- `openPr` infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- No CLI module outside `resolveBranchPrefix` and `consts.ts` hardcodes `'lump/'` for branch prefix matching or formatting.
- `npm run lint`, `npm run check-types`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
