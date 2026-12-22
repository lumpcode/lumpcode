# Branch resolution

Primary, discovery, and base branches across shared and dedicated modes. User doc: `packages/apps/cli/DOCS/start/run.md`.

### Branch formulas
- **Execution vs discovery**: `baseBranch` (where work branches off and `finished` is read) is separate from `discoveryBranch` / `discoveryBranches` (mutually exclusive; exact names or git refname globs).
- **Primary**: `effectivePrimaryBranches` = non-empty `primaryBranches` else `[primaryBranch]` (unexpanded); `resolvePrimaryBranch` picks the first **exact** entry (all-glob throws).
- **Discovery**: `resolvedDiscoveryBranch` = CLI `--discoveryBranch`, else first exact discovery rule, else `primaryBranch` (pattern-only lumps require `--discoveryBranch` for manual `run` / `lump-plan` / `lump-status`).
- **Base**: `resolvedBaseBranch` = lump `baseBranch ?? resolvedDiscoveryBranch ?? primaryBranch`. Drives context status, `git switch -C lump/<lump>/<branchSuffix> origin/<resolvedBaseBranch>`, and teardown.
- **Function `baseBranch` (`BaseBranchFn`)**: `jsConfigToRunLumpInput` (`packages/apps/cli/src/utils/jsConfigToRunLumpInput/main.ts`) evaluates `contexts` once and caches the promise via `memoizeContextsFn` (rejections clear the cache) so `runLump` / `planLumpFromJsConfig` do not invoke `contexts` twice.

### Dedicated vs shared mode
- **Dedicated allowlist**: each discovery rule must match an entry in configured `effectivePrimaryBranches` (`validateLumpDiscoveryBranchAllowlist`, never duplicated in command handlers). On a worker, a branch outside the lump's rules yields no line.
- **Watched branches**: `primaryBranches` globs expand against the tick's last `ls-remote` (primary first). Git's `*` crosses `/`, so `postFilterBranchShortName` applies `branchMatchesGitGlob` (`feature/*` drops `feature/x/y`). A lump's candidates are watched branches containing `.lumpcode/lumps/<lump>/` at `origin/<b>` (must be committed and pushed).
- **Shared mode**: runs in-place on `HEAD` (dirty tree allowed; detached `HEAD` fails `assertSharedRunHead`); no allowlist, no `lump/…` branches, `start`/`restart`/`dashboard` fail `sharedModeNoWorker`. `run` ignores lump `discoveryBranch*` and `--discoveryBranch`; inspect commands honor concrete `--discoveryBranch`.
- **Inspect commands (`lump-plan`, `lump-status`, `context-status`)**: non-destructive; dedicated mode runs through a branch discovery child on a discovery slot, never main-worktree disk. Shared resolver: `resolveInspectBaseBranch` (`packages/apps/cli/src/utils/resolveInspectBaseBranch/main.ts`).
- **`refreshCommand` & `envFiles`**: read from `project.json` at `origin/<primary>` (overridable in `local.json`); run on discovery slot moves (`REFRESH_COMMAND_TIMEOUT_MS` 15 min; failure aborts the move) and in executors (at worktree creation and after switch). Shared `run` never runs them.
