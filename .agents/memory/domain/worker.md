# Worker

Worker lifecycle, scheduling, execution, sessions, and observation (`packages/apps/cli/src/`). Entities: `ontology/worker.md`. Diagram: `domain/worker.excalidraw`. Locks: `domain/locks.md`. Worktrees: `domain/workspaces.md`. Followup hosts: `domain/followup.md`.

### Lifecycle
- **Launch & warnings**: only `start`, `restart`, and `setup` (when user opts in) launch the worker (`utils/startWorker`, checks git ≥ 2.33, rejects shared mode). Other commands never relaunch; when `desired: running` has no supervisor lock, `worker-status` / preAction warn (`utils/workerNotRunningWarning`). No systemd/launchd unit — reboots require `lumpcode start`.
- **Crash recovery**: `state.json` `desired` is written only by `start`, `stop`, `restart`. Supervisor restarts a crashed orchestrator with backoff (5 s → 5 min; reset after 10 min uptime). Long-lived process waits: 30 s SIGTERM, then SIGKILL.
- **Stop & drain**: `stop` writes `desired: stopped`, lets running executors finish/push, then exits (returns immediately while draining; with no supervisor, stops orchestrator and leaves executors detached). `stop --force` aborts worker executors cleanly (`cancelled`, contexts stay `toDo`). Never touches `lumpcode run`.
- **Restart & environment**: `restart` stops supervisor/orchestrator (executors continue), keeps `state.json` `maxParallelRun` unless `--maxParallelRun` is passed, and reloads `project.json` (`origin/<primary>`), `local.json`, and `state.json`. Start from a login shell (`zsh -lic` / `bash -lc`) so `~/.local/bin` agent CLIs are on `PATH`.
- **Internal entries (`utils/internalEntry`)**: deletes `LUMPCODE_INTERNAL_ENTRY` from child env (so agent/refresh calls to `lumpcode` run the real CLI) and silences unprefixed config warnings on stderr. Spawners (`startWorker`, `launchOrchestrator`, the dispatcher, branch discovery, session deletion, followup hosts) import `utils/spawnInternalEntry` (spawn helper, entry inputs, protocol constants), never `utils/internalEntry`, which imports every worker process and would close an import cycle.

### Scheduling (Tick, Planner, Dispatcher)
- **Capacity (`maxParallelRun`)**: counts worker `LumpExecution`s only (`dueItemId` + live owner, plus started-but-unclaimed executors); `lumpcode run` never counts.
- **Tick (`utils/orchestratorTick`, every 30 s)**:
  - Prunes `gone` branches by comparing local `refs/remotes/origin/*` against the last successful `ls-remote`.
  - When `readComplete` is `true` and zero `.lumpcode/groups/*.{json,yml,yaml}` files (including inert copies) and zero `.lumpcode/daemons/` entries exist on any watched branch, synthesizes an implicit `default` group (`implicit: true`, `discoveryBranch: <primary>`, `*/5 * * * *` UTC, all lumps).
  - Enqueues due cycles (`lump × weight`, 1–10 reduced by gcd, smooth weighted round-robin) when cron is past `lastFiredAt` (`groups/<id>.cron.json`).
  - Coalesces occurrences while cron items remain queued/running (only resuming half-written cycles with `dueAt > lastFiredAt`). New/re-enabled/disabled/invalid groups set `lastFiredAt = now` so enabling never fires retroactively. Never runs user code.
- **Unseen is not gone**: until every watched branch on the remote is read once after startup (an exact `primaryBranches` entry missing on origin has nothing to read), the planner neither claims nor cancels due items for unseen groups/lumps, and the tick deletes no cron state.
- **Planner (`utils/orchestratorPlanner`)**:
  - Claims first *n* due items (`dueAt`, group, `cyclePosition`). Spawns per-branch discovery children (up to `maxDiscoveryWorktrees`, 15 min read timeout after `LUMPCODE_BRANCH_DISCOVERY_READING`, 60 s `readyDelayMs` per batch).
  - Ignores stale reads (`startedAt <= lsRemoteAt` unless `sha === remoteSha`); re-queues `unread` items (`waiting`); caches `noLine` lumps by `(branch, sha, lumpName, localConfigFingerprint)`, except a lump a `disabled` function skipped (re-run on every read).
  - Under `contextReservation` lock: recovers execution orphans, excludes reserved contexts, ranks one planning queue per lump (strict priority, ties in `discoveryBranches` order), applies `maximumNumberOfConcurrentBranches`, checks group cancellation right before enqueue, else completes `nothingToDo`.
- **Dispatcher (`utils/orchestratorDispatcher`)**: lists `queued/` before `running/` (avoids zero-counting races), spawns detached executors FIFO up to `maxParallelRun`. Retries pre-claim exits with backoff (5 s → 5 min); 5 failures end `failed`.
- **File queue guarantees (`utils/fileQueue`)**: orphan adoption renames atomically to `.orphan.json` (serialized in-process via `recoveriesInProcess`); `done/` writes via `fs.link` (first writer wins); `requestCancel` writes `cancel-requested/` before signalling so killed executors record `cancelled` instead of `orphaned`.

### Execution & cleanup
- **Executor (`utils/runExecutor`)**: refreshes refs (failure → `failed`), creates locked execution worktree at latest discovery sha, copies `envFiles`, runs `refreshCommand`, loads config, revalidates the persisted planned contexts against remote git status without re-calling `contexts()` (`nothingToDo` if none left, no re-ranking), switches to `lump/<lump>/<branchSuffix>`, re-runs `refreshCommand` + `removeEnvFilesNotIgnored`, runs `workflow`, pushes. Removes worktree and local branch on every exit, unless it hands them over to a followup (`domain/followup.md`).
- **Independent `lumpcode run` (`utils/runIndependentLumpExecution`)**: plans via child discovery + shared planner (`enqueueClaimed`) and runs the executor in-process with trigger `'run'` (shared mode runs in-place without queues).
- **Orphans & leftovers (`utils/killExecutionLeftovers`)**: kills dead run's tracked process groups/systemd scopes (with startId/pgid checks), then removes its worktree if lock reason still matches. Called by orphan recovery, supervisor cleanup, `claimExecutionWorktreePath`, and `cancel --force`.
- **Followups**: the supervisor relaunches dead followup hosts (`utils/followupHost/supervise.ts`) and the tick runs the closed-branch sweep (`utils/followupHost/sweep.ts`); both stop while the worker is stopped, and live hosts outlive `stop` / `restart`.
- **Supervisor pass (`utils/cleanupWorkerLeftovers`)**, in order: dead executors' leftovers → stale execution worktrees → dead mirror refs → discovery slots → local branches → dead lock files → hourly `logRetention` (`worker.log`, transcripts, history, `done/`).
- **`lumpcode cancel`**: cancels queued items immediately, sends `requestCancel` + SIGTERM to running executors (or SIGKILL + immediate orphan recovery with `--force`). Never marks work finished.

### Sessions
- Registry (`utils/sessionRegistry`, `sessions.json`): under leaf lock `locks/sessions/`; atomic writes, preserves unknown fields, renames corrupt files to `.broken`, treats newer schema versions read-only. Tracks cleanup targets only (never context status).
- Ephemeral sessions delete in-process at scope end (`onScopeEnd`, before commit/push). Dead-owner ephemeral sessions and idle/`finished` `'context'` sessions are swept (`utils/sweepSessions`, per tick and before `lumpcode run`) and handed to detached `session-deletion` (`deleteSession`). Failed deletions still drop the record with one warning.

### Observation, trust & 0.11 migration
- Commands: `worker-status` (`--json`), `worker-log` (prefixed lines; `tail -c +<bytes+1> -f` stays on rotated fd), `transcript`, `dashboard` (read-only, no auth yet; warns on non-loopback `--bind`).
- `.lumpcode/` configs, group files, and command modules are trusted executable code.
- 0.11 migration: warns on `.lumpcode/daemons/` without groups (`legacyDaemonConfigWarning`), rejects removed CLI names (`removedCliNames`), and `start` refuses / `stop` halts live 0.11 daemon processes (`legacyDaemonProcesses`).
