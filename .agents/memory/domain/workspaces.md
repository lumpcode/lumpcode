# Workspaces and worktrees

Execution and discovery worktrees, `envFiles`, `maximumNumberOfConcurrentBranches`, and `clean`. Canonical user doc: `packages/apps/cli/DOCS/start/run.md`.

### Execution worktrees (dedicated vs shared)
- **Shared `run`**: runs in-place on `sourceProjectRoot` (dirty tree allowed; no worktree, no auto commit/push; `push` ignored; interactive `promptSharedRunReview` `[c]`/`[e]` after success).
- **Execution worktree (dedicated)**: `.lumpcode/worktrees/<work branch>/` (`branchWorkspacePath`), created detached + locked (`git worktree add --detach --lock --reason <WorktreeLockReason>`), switched to `lump/<lump>/<branchSuffix>` at setup. `RunLumpInput.projectRoot` is the execution worktree (for `contexts`/`files()`/status) while `workflowProjectRoot` passes the main worktree (`WorkflowInput.projectRoot`, history, transcripts).
- **Ownership & cleanup**: acquired solely via `claimExecutionWorktreePath` (dead/unlocked owners go through `killExecutionLeftovers`). Executor deletes worktree + local branch on every exit, unless a followup takes them over (kept while its record exists, `utils/followupWorktree`); supervisor removes stale ones.
- **Gitignore isolation (`appendMissingGitignoreLines`)**: in linked worktrees (execution or discovery slot), appends to `<git-common-dir>/info/exclude` instead of root `.gitignore` so TS transpile/transcripts never dirty tracked files before `git switch -C`.

### Discovery worktree pool (`ensureDiscoveryWorktreeLatest`)
- `maxDiscoveryWorktrees` slots: slot `0` = main worktree (chosen last on tie), slots `1+` = `.lumpcode/discovery/<index>/`.
- Moves on demand (`git switch --discard-changes` + `reset --hard origin/<b>` under `gitCommonDirLock`; checks `git worktree list --porcelain` first so pool collisions re-pick and outside checkouts fail; tracked edits discarded, untracked files kept; `lumpcode-refreshed` skips redundant moves). Move timeout (`15 min`) kills `refreshCommand` and waits `30 s` grace before releasing slot lock.
- Supervisor (`cleanDiscoverySlots`) detaches slots only when `%(upstream:track)` is `[gone]` and removes slots `>= poolSize` (never slot `0`). Executors never touch discovery slots.

### Ref refresh, `envFiles` & `codeBasePaths`
- **`refreshRemoteTrackingRefs`**: reads local `refs/remotes/origin/*` *before* `ls-remote` (so concurrent pushes aren't treated as gone), uses per-process sequence mirror refs `refs/lumpcode/mirror/<pid>-<startId>/<seq>/<branch>`, retries once on missing remote ref, enforces 10 min network timeout and destroys pipes on kill.
- **`envFiles` (`copyEnvFiles`)**: globs relative to main worktree matching ignored files (wholly ignored dirs like `node_modules/` are never entered), copied into non-0 slots on move and execution worktrees at creation; files not ignored on target branch are removed after switch (`removeEnvFilesNotIgnored`).
- **`getCodeBasePaths`** (`packages/core/src/helpers/getCodeBasePaths/main.ts`): uses `git ls-files -z -c -o --exclude-standard` minus `-d` (reports nested repos/worktrees as `isDir: true` without entering them).

### Open-branch cap (`maximumNumberOfConcurrentBranches`)
- Enforced lump-wide in dedicated mode under `contextReservation` lock (checked after candidate selection in `lumpcode run` so `nothingToDo` wins over cap error; skipped in shared mode; reported in `lump-plan` via `evaluateTooManyOpenBranchesSkip`).
- Counts `lump/<lumpName>/*` heads (`listOpenLumpBranches` / `countOpenLumpBranches`) plus queued, running, and recently pushed `LumpExecution` branches.
- Excludes a remote branch only when its tip or every `LUMP: <lumpName> - <contextName>` line it carries is already reachable from a non-`lump/` origin tracking ref (does not fetch). On `ls-remote` failure, `planIndependentLumpExecution` fails planning, while `countOpenLumpBranches` counts only `extraBranchNames` (`0` when omitted).

### Cleanup (`lumpcode clean`)
- Refreshes tracking refs first (aborts on failure), then deletes `lump/…` branches (remote + local, one git call per side so partial failures report accurately) and `.lumpcode/worktrees/` folders; `deletedBranches` counts only branches where every targeted side succeeded.
- `--contextName` (requires `--lumpName`) deletes only `lump/<lumpName>/*` branches whose marker commit is not yet reachable from a non-`lump/` remote head (`discoverByContext`).
