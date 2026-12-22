# Workspace locks

Worker locks, lock ordering, path locks, and the `workspaceFileLock` protocol (CLI only). Diagram: `domain/worker.excalidraw`.

### Lock types & ordering
- **Process locks** (`acquireWorkerProcessLock`, `locks/{supervisor,orchestrator}/`, fail mode): one supervisor and one orchestrator per project; duplicates exit.
- **Context reservation lock** (`acquireContextReservationLock`, `locks/contextReservation/`, wait mode): held by planner / `lumpcode run` only while recovering execution orphans, reading reservations, and writing `LumpExecution`s — never during branch discovery.
- **Discovery worktree slot locks** (`acquireDiscoveryWorktreeSlotLock`, `locks/discoveryWorktreeSlots/<index>/`, wait mode): taken by the branch discovery child for slot moves/reads; supervisor cleanup takes it in fail mode and skips held slots.
- **Session registry lock** (`acquireSessionRegistryLock`, `locks/sessions/`, wait mode): leaf lock (no nested locks, no data deletion while held); reads take it too because broken-file repair is a write.
- **Git common-dir lock** (`utils/gitCommonDirLock`, `~/.lumpcode/git-common-dir-locks/`, busy code `gitCommonDirBusy`, keyed by `git rev-parse --git-common-dir`): wraps every local mutation of shared `.git` (`update-ref`, `worktree add/lock/remove`, `switch`, `reset`, `gitDiscardFn`, commit, push). Never held across network calls (fetches use mirror refs first).
- **`workspacePathLock`**: shared-mode `run` only (`withWorkspaceLockHooks`, wait mode, busy code `workspacePathBusy`). Execution worktrees are owned via their git worktree lock reason instead.
- **Strict acquisition order**: `contextReservation` → `discoveryWorktreeSlots/<index>` → `gitCommonDir`. Never acquire an earlier lock while holding a later one (e.g. `killExecutionLeftovers` takes the git lock itself, so callers must not hold it).

### `workspaceFileLock` protocol
- Internal to `workspacePathLock`, `gitCommonDirLock`, and `workerLocks`. Do not duplicate core planning in CLI to derive lock keys.
- **Acquisition**: each attempt creates `<pathHash>.<pid>.<startId>.<token>.lock` (or `<pid>.<startId>.<token>.lock` for folder locks), lists the dir, and succeeds only if its file is the sole live contender; otherwise deletes its exact filename and backs off.
- **Liveness**: other PIDs are checked via OS process + `readProcessStartId` (mismatch = reused PID = stale; Windows/missing startId falls back to PID). Same-PID concurrency uses an in-memory `heldTokens` set (added before create, removed after delete). Requires local filesystem visibility and one PID namespace per `~/.lumpcode`.
- **v0.10 compatibility** (path locks only; ticket `drop-legacy-lock-json`): sole holders also write `<pathHash>.lock.json` atomically (`link` / `wx`).
- **Tests**: `workspaceFileLock/multiProcess.unit.test.ts` stress-tests multi-process contention; keep it when changing the protocol.
