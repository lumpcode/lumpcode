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
- Read `branchPrefix` from `origin/<primaryBranch>` in dedicated mode and worker processes (and from disk in shared mode), matching existing `project.json` semantics.
- Wire `branchPrefix` through every CLI branch, worktree, cleanup, worker, followup-teardown, and `openPr` touchpoint.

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
| `@lumpcode/cli` util | `resolveBranchPrefix(config?)` | Single canonical owner returning the effective `branchPrefix` (default `'lump/'`). |
| `@lumpcode/recipes` `OpenPrInput` | `branchPrefix?: string` | Lets `openPr` infer `lumpName` from non-`lump/` work branches when `lumpName` is omitted. |

### 1. `project.json` schema, source of truth, and validation

```json
// .lumpcode/project.json (project-only; rejected in local.json)
{
  "branchPrefix": "auto/"
}
```

- **Source of truth**:
  - Dedicated mode and all worker processes (orchestrator, executors, followup hosts, dedicated `run`, dedicated `clean`) read `project.json` from `origin/<primaryBranch>` via `readProjectLocalConfig({ projectJsonSource: 'originPrimary' })`.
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

- Canonical owner: `resolveBranchPrefix(config?: { branchPrefix?: string }): string` in `packages/apps/cli/src/utils/resolveBranchPrefix/main.ts` (zero `zod` imports).
- Foundational helpers (all default `branchPrefix = LUMP_BRANCH_PREFIX` = `'lump/'`):
  - `lumpBranchName({ lumpName, branchSuffix, branchPrefix? })` → `<branchPrefix><lumpName>/<branchSuffix>`.
  - `lumpBranchGlob({ lumpName?, branchPrefix? })` → `<branchPrefix><lumpName>/*` or `<branchPrefix>*`.
  - `lumpWorktreePath({ executionWorkspacePath, branchName, branchPrefix? })`.
  - `isNonLumpRemoteTrackingRef(refShortName, branchPrefix?)` and `isReachableFromNonLumpRemoteHead({ cwd, commitHash, branchPrefix? })`.
- Run, plan, status, and CLI commands:
  - `countOpenLumpBranches` / `listOpenLumpBranches`, `buildContextStatusRecord` / `updateContextStatusRecord`, `makeLumpWorkspaceFns`, `branchWorkspacePath`, `jsConfigToRunLumpInput` (widen `localConfig` to `LocalConfig | ResolvedProjectLocalConfig`) + `jsConfigToRunLumpInput/helpers.ts` (`makeBranchFn`), `runLumpFromJsConfig` (`main.ts`, `withWorkspaceLockHooks.ts`, `evaluateTooManyOpenBranchesSkip.ts`), `planLumpFromJsConfig`, `discoverBranch` (`inspectBranch`).
  - `commands/clean/main.ts`: in dedicated mode, after `refreshRemoteTrackingRefs`, reads `originPrimary` config to resolve `branchPrefix` (disk in shared mode); discovers and deletes `<branchPrefix>*` branches, never touching non-lump branches.
  - `commands/context-status/main.ts`, `commands/lump-status/main.ts`, `commands/transcript/main.ts`, `commands/followup-close/main.ts`.
- Worker planning, execution, cleanup, and followup teardown:
  - `lumpExecutionPlanning` (`recoverExecutionOrphans`, `readReservations`, `listLumpRemoteHeads`, `openLumpBranches`), `planIndependentLumpExecution`, `runIndependentLumpExecution`, `orchestratorPlanner`, `orchestratorDispatcher`, `runOrchestrator`, `runExecutor`, `readWorkerStatus` (pick `branchPrefix` on `localConfig`).
  - `executionWorktree` (`removeExecutionWorktree`), `pruneLocalBranches`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `claimExecutionWorktreePath`, `cleanupWorkerLeftovers`, `runWorkerSupervisor`, `followupWorktree` (`removeFollowupWorktree`), `followupHost/close.ts` (`closeFollowupCleanup`, `forceCloseFollowup`), `followupHost/main.ts`.
- `@lumpcode/recipes` `openPr`:
  - Add optional `branchPrefix?: string` (default `'lump/'`) to `OpenPrInput` for `lumpNameFromBranch`.
- Keep every modified file ≤ 300 effective lines (`npm run lint`); extract small helpers where files are near the limit (`runExecutor/main.ts` 299, `planLumpFromJsConfig/main.ts` 298, `orchestratorPlanner/main.ts` 294, `discoverBranch/main.ts` 292).

## Testing strategy

- **Unit (`@lumpcode/cli`)**:
  - `readProjectLocalConfig/unit.test.ts`: valid `branchPrefix`, invalid segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`, missing trailing `/`), `local.json` rejection, primary-branch and glob collision checks on both standalone `project.json` and merged config.
  - `resolveBranchPrefix/unit.test.ts`, `lumpBranchName/unit.test.ts`, `lumpBranchGlob/unit.test.ts`, `getLumpWorktreePath/unit.test.ts`, `isReachableFromNonLumpRemoteHead/unit.test.ts`, `countOpenLumpBranches/unit.test.ts`, `commands/clean/unit.test.ts`.
  - `npm run check-types` verifies `ResolvedProjectLocalConfig.types.test.ts` parity.
- **Integration (`@lumpcode/cli` & `@lumpcode/recipes`)**:
  - `runLumpFromJsConfig/customBranchPrefix.integration.test.ts`: dedicated run + `lump-plan --plan` + `clean` with `"branchPrefix": "auto/"`, verifying `auto/<lump>/<ctx>` branch creation, open-branch counting, and preservation of `feature/*` branches.
  - `pruneLocalBranches/integration.test.ts`: prunes unreferenced `auto/*` branches and spares non-lump branches.
  - `packages/recipes/src/kit/openPr/integration.test.ts`: infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Worker / dedicated run E2E with committed `"branchPrefix": "auto/"` in `project.json`.

## Docs updates

- `packages/apps/cli/DOCS/config/project.md`: document `branchPrefix` (single dedicated namespace, validation rules, read from `origin/<primaryBranch>` in dedicated/worker runs, merge or clean open branches before changing).
- `packages/apps/cli/DOCS/start/terms.md`: note that work branches default to `lump/` and follow `project.json` `branchPrefix`.
- `packages/apps/cli/DOCS/reference/commands.md`: note that `clean` scopes to configured `branchPrefix`.

## Acceptance criteria

- Setting `"branchPrefix": "auto/"` in `project.json` on `origin/<primaryBranch>` causes dedicated runs, `lump-plan --plan`, worker runs, and `readWorkerStatus` to use `auto/<lump>/<suffix>` branches without throwing in `lumpWorktreePath`.
- `countOpenLumpBranches`, `clean` (reading `originPrimary` in dedicated mode), `pruneLocalBranches`, `removeExecutionWorktree`, and followup teardown operate on `auto/*` and never delete `main`, `dev`, or `feature/*`.
- `project.json` rejects invalid `branchPrefix` segments (`../`, `./`, `a..b/`, `.hidden/`, `foo.lock/`, `-bad/`), `local.json` overrides, and collisions with `primaryBranch`, `projectBaseBranch`, or `primaryBranches` (including globs such as `auto/*`).
- `openPr` infers `lumpName` from `auto/<lump>/<suffix>` when `branchPrefix: 'auto/'` is passed.
- No CLI module outside `resolveBranchPrefix` and `consts.ts` hardcodes `'lump/'` for branch prefix matching or formatting.
- `npm run lint`, `npm run check-types`, unit/integration tests, and `npm run test:e2e:ci -w=@lumpcode/cli` pass with every modified file ≤ 300 effective lines.
