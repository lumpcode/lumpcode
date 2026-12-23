# Requirements: Followup host, registry, and lifecycle (`followup-host`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **30** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `workspace-handover` |
| **Packages** | `@lumpcode/cli` (primary: `followupRegistry`, `followupHost`, `internalEntry`, `workerLocks`, `workspaceFileLock`, `runExecutor`, `runWorkerSupervisor`, `runOrchestratorTick`, `sweepSessions`, `retainLumpcodeLogs`, shared `killTrackedCalls`). `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/recipes` stay unchanged |

Implements umbrella decisions 2, 3, 4, 5, 6, 7, 14, 15, and 21 from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

A followup must outlive `lumpcode run` and its executor, survive crashes and worker restarts, reload its lump config from `origin/<discoveryBranch>` on start/relaunch, and clean up every resource when its pushed branch merges or is deleted or when closed explicitly. Without one canonical lifecycle owner, executors, supervisor, orchestrator, and CLI commands would race on spawning, closing, backoff, and cleanup.

## Goals

1. Persist one atomic JSON record per followup (`~/.lumpcode/workers/<project>/followups/<id>.json`) as the single desired state, with race-free per-id locks.
2. Adopt a **single-reconciler model**: `runFollowupHost` (guarded by `locks/followupHosts/<id>/`) is the sole start/close executor, and `superviseFollowups` (30 s, strictly no network) is the sole relaunch and backoff owner (covering caught errors, `SIGKILL`, OOM, and init timeouts).
3. Load lump config via a borrowed discovery worktree slot (`ensureDiscoveryWorktreeLatest`), preloading default `agent.command`, always releasing the slot before `followup` or close cleanup, and falling back to `workspacePath/.lumpcode` when `origin/<discoveryBranch>` was deleted.
4. Detect closed pushed branches in `runOrchestratorTick` (30 s, reusing `ls-remote --heads origin`, guarding `'branchDeleted'` against snapshot races, and refreshing `baseBranch` only when its sha moved).
5. Protect active followups' `'context'` sessions (`sweepSessions`) and transcripts (`retainLumpcodeLogs`), and guarantee close always converges.

## Non-goals

- Full `FollowupInput` authoring surface (`contexts.ofCommit`, `lock`, `git`, `once`, `state`, `lump-plan`, transcript formatting): handled in `followup-api`.
- CLI commands `followup-list` / `followup-close` (handled in `followup-commands`, reusing `runFollowupHost` and `forceCloseFollowup`).
- Windows followups (warns and skips) or shared mode (handled in `followup-api`).
- Regular CLI commands relaunching dead hosts.

## Proposed behavior and UX

### Followup record and locks (`packages/apps/cli/src/utils/followupRegistry/main.ts`)

Single canonical owner of `~/.lumpcode/workers/<project>/followups/<id>.json`; no other module may write or delete record files directly.

```ts
export type FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed';

export type FollowupRecordContext = {
  context: Context;
  result: ContextResult['result'];
  pushed: boolean;
};

export type FollowupRecord = {
  version: 1;
  /** Same as LumpExecution.id (`le-...`). */
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  /** Always set (`lump/<lump>/<suffix>`), even when `pushed` is false. */
  workBranch: string;
  pushed: boolean;
  workspacePath: string;
  lumpVariables: LumpVariables;
  contexts: FollowupRecordContext[];
  startedAt: string;
  once: Record<string, JsonValue>;
  state: Record<string, JsonValue>;
  owner?: ProcessOwner & {
    /** `true` for detached `followup-host` (own process group); `false` for inline `followup-close`. */
    detached?: boolean;
  };
  /** Written by host on start; read by `superviseFollowups` to compute uptime and backoff. */
  lastStartedAt?: string;
  calls: ExecutorLeftovers['calls'];
  closeRequest?: { reason: FollowupCloseReason; requestedAt: string };
  dormant?: { since: string; discoverySha?: string };
  /** Solely owned and updated by `superviseFollowups`. */
  backoff?: { attempts: number; nextRelaunchAt: string; lastDeadOwner?: ProcessOwner };
};
```

- **Locks (`workerLocks/main.ts`)**:
  - `acquireFollowupRecordLock` -> `locks/followups/<id>/` (wait mode, **leaf lock**: never acquire `discoveryWorktreeSlots`, `gitCommonDir`, or `sessions` while held).
  - `acquireFollowupHostLock` -> `locks/followupHosts/<id>/` (fail mode; enforces at most one active runner per id).
  - Include `followups/*` and `followupHosts/*` in `removeWorkerLocksHeldByDeadPid`.
- **`openFollowupRegistry`**: `create`, `read` (preserves unknown fields), `list` (warns and skips corrupt JSON), `update` (atomic read-modify-write under record lock), and `remove` (deletes `<id>.json`, then best-effort removes empty `locks/followups/<id>/` and `locks/followupHosts/<id>/` dirs).
- **Race-free lock-dir pruning (`workspaceFileLock/main.ts`)**: `tryAcquireWorkspaceFileLockOnce` recovers from `ENOENT` on `fs.writeFile` by recreating `locksDir` (`fs.mkdir(..., { recursive: true })`) and retrying, so pruning empty per-id lock dirs never crashes a sleeping contender.

### Detached internal entry (`'followup-host'`) and `runFollowupHost`

Keeping `process.exit` and global crash handlers solely in `followupHostEntry` (`internalEntry/main.ts`) lets dead-host `followup-close --json` call `runFollowupHost` directly without truncating stdout or duplicating close logic.

- `'followup-host'` internal entry stdin: `{ followupId, projectRoot, globalConfigFolderPath, projectName, verbose? }`, spawned detached (`detached: true`, own process group, stderr to `worker.log`, `unref()`).
- `followupHostEntry` installs `unhandledRejection` / `uncaughtException` handlers (log to `worker.log`, exit `1`), calls `runFollowupHost({ ..., detached: true })`, and maps `FollowupHostOutcome` (`'closed' | 'busy' | 'absent' | 'dormant' | 'stopped'` -> exit `0`; `'failed'` -> exit `1`).
- **`runFollowupHost`** (`packages/apps/cli/src/utils/followupHost/main.ts`) returns `Promise<FollowupHostOutcome>`, always releasing its signal listeners, timers, and host lock in `finally`:
  1. Read record; return `'absent'` if missing.
  2. Acquire `acquireFollowupHostLock` (fail mode); if busy, log and return `'busy'`.
  3. Update `record.owner = { pid: process.pid, startId, detached: input.detached === true }`, `record.lastStartedAt = now`, and `record.calls = []` via `followupRegistry.update` (never writes `record.backoff`).
  4. Call `ensureFollowupWorktree({ ..., closing: record.closeRequest !== undefined })`. If `closeRequest` is set and `origin/<workBranch>` was deleted, `{ recreated: false, missing: true }` lets close continue.
  5. **Config load (release slot in `finally` before `followup` or `closeFollowupCleanup` to avoid a 16-min self-deadlock with `deleteSessionsOutOfProcess`):**
     - Resolve `poolSize` via `resolveWorkerCapacity({ state, localConfig })`.
     - Borrow discovery slot via `ensureDiscoveryWorktreeLatest` for `origin/<record.discoveryBranch>`. If `origin/<record.discoveryBranch>` was deleted and `workspacePath` exists, fall back to `workspacePath/.lumpcode` with a warning (keeps `feature/*` coordinators closable after merge).
     - Load config (`getJsConfigFromLumpName` + `applyLumpConfigDefaults`), record discovery sha, and **preload default `agent.command`** before releasing the slot.
     - After slot release: if config failed to load or lacks a `followup` function, run `closeFollowupCleanup` (without `onClose` handlers) and return `'closed'` when `record.closeRequest` is set; otherwise fail (`'failed'`) on load error or mark `record.dormant = { since: now, discoverySha }` and return `'dormant'` when `followup` is absent.
  6. Clear `record.dormant`. Track live calls via `onLiveStepIsolationChange` using `followupRegistry.update` (never whole-file overwrite).
  7. Signals and close detection (no `fs.watch`, since atomic rename invalidates inodes):
     - `SIGTERM` / `SIGINT` / `SIGHUP`: abort host `AbortController`, flush `calls`, return `'stopped'` without running `onClose` or removing worktree/record when `closeRequest` is absent (restartable on reboot).
     - `SIGUSR1` + **5 s fallback poll** (`FOLLOWUP_CLOSE_POLL_INTERVAL_MS = 5_000`) reading `registry.read(id)`: marks closed immediately when `closeRequest` appears and schedules close once `followup` resolves and active `lock()` / in-flight calls drain.
  8. Invoke `jsConfig.followup(input)` with `FOLLOWUP_INIT_TIMEOUT_MS` (**5 min**, injectable):
     - Exceeding 5 min logs an error (`followup() did not return within 5 minutes; register listeners and return`) and returns `'failed'`.
     - If `followup` throws while `record.closeRequest` is already set: log warning, run `closeFollowupCleanup` (with any `onClose` handlers already registered), and return `'closed'` so close always converges.
     - If `followup` throws without `closeRequest`: log error, skip `onClose`, keep record/workspace/`once`/`state`, return `'failed'`.
     - If `followup` resolves with close requested: run `closeFollowupCleanup` and return `'closed'`. Otherwise stay alive until closed or terminated.

### Close sequence (`closeFollowupCleanup`) and external close (`requestFollowupClose`, `forceCloseFollowup`)

Canonical close owner in `followupHost/main.ts` (always invoked **after** any discovery slot is released):
1. Mark closed (`isClosed()` true, `git` refuses pushed-branch writes, new `lock()` entries refused).
2. Exit `lock`'s `AsyncLocalStorage` and drain any active `lock()` and in-flight `agent`/`shell` calls (skipped in `--force`).
3. Run `onClose({ reason })` handlers in registration order (skipped in `--force`; handler throws are logged and do not block remaining handlers or cleanup).
4. End ephemeral agent scopes (`onScopeEnd`, wired by `followup-api`).
5. Delete `lifespan: 'context'` sessions matching `record.lumpName`, `context.name` in `record.contexts`, **and `normalized(session.cwd) === normalized(record.workspacePath)`** (never deleting another run's session for a re-run or `notPushed` context). Call `deleteSessionsOutOfProcess` only when `taken.length > 0`.
6. Remove worktree and local branch via `removeFollowupWorktree` (skipped cleanly if absent).
7. Kill remaining `record.calls` via shared `killTrackedCalls` (extracted from `killExecutionLeftovers`).
8. Remove record (`registry.remove(id)`) **last** (pruning empty per-id lock dirs).

External close helpers:
- `requestFollowupClose`: atomically writes `closeRequest: { reason, requestedAt }` (preserving any existing one) and sends `SIGUSR1` to a live `record.owner` (re-checking `pid + startId`).
- `forceCloseFollowup`: writes `closeRequest`, kills live `record.owner` (re-checking `pid + startId`; sends `SIGKILL` to `-owner.pid` **only when `owner.detached === true`**, and always sends `SIGKILL` to `owner.pid`), kills `record.calls` via `killTrackedCalls`, clears dead host lock files, acquires `acquireFollowupHostLock`, and runs `closeFollowupCleanup` skipping `onClose` handlers.

### Supervisor (`superviseFollowups`, 30 s, no network) and orchestrator tick (`sweepClosedFollowups`, 30 s)

- **`superviseFollowups`** (called on each `runWorkerSupervisor` pass when `desired === 'running'`, after `cleanupWorkerLeftovers`):
  - Skips any record with a live `locks/followupHosts/<id>/` holder or live `record.owner`.
  - For each dead/unowned record: kills leftover `record.calls` via `killTrackedCalls` and clears `record.calls`.
  - If `record.closeRequest` is set: spawns `followup-host` immediately (ignoring `dormant` and `backoff`).
  - Else if `record.dormant` is set: checks local `refs/remotes/origin/<discoveryBranch>` sha (zero network); if changed from `dormant.discoverySha` (or unset), clears `dormant` and spawns `followup-host`.
  - Else (**sole owner of exponential backoff**, covering caught errors, `SIGKILL`, OOM, and 5-min init timeouts): when `record.owner` is new since `backoff.lastDeadOwner`, computes `uptimeMs = now - Date.parse(lastStartedAt ?? startedAt)`; `>= 10 min` resets `attempts = 1` (`5 s`), `< 10 min` increments `attempts` (`min(5 s * 2^(attempts - 1), 5 min)`). Spawns `followup-host` once `now >= nextRelaunchAt`.
  - `stop`, `stop --force`, and `restart` never touch followup hosts.
- **`sweepClosedFollowups`** (called in `runOrchestratorTick` after `lsRemoteHeads()` succeeds):
  - Captures `lsRemoteStartedAt = Date.now()` **before** `lsRemoteHeads()` runs.
  - Snapshot-race trace:
    - Orchestrator tick starts `lsRemoteHeads` at $T_0$ (`lsRemoteStartedAt = T_0`)
    - Then executor pushes `workBranch` and creates `followups/<id>.json` at $T_1 > T_0$
    - Then `sweepClosedFollowups` runs at $T_2$ with $T_0$'s snapshot
    - So `Date.parse(record.startedAt) >= lsRemoteStartedAt` skips `'branchDeleted'` until the next tick
  - Lists `pushed: true` records with no `closeRequest`; returns immediately if none.
  - Compares `remoteHeads.get(baseBranch)` against local `refs/remotes/origin/<baseBranch>` and calls `refreshRemoteTrackingRefs` **only** for `baseBranch` values whose remote sha changed (or local tracking ref is missing). On refresh error, logs warning and skips records on that `baseBranch`.
  - Computes `getContextStatuses(..., skipRefresh: true)` for pushed contexts only: all `'finished'` -> `requestFollowupClose({ reason: 'merged' })`; else `!remoteHeads.has(workBranch) && Date.parse(record.startedAt) < lsRemoteStartedAt` -> `requestFollowupClose({ reason: 'branchDeleted' })`.

### `sweepSessions`, `runExecutor`, and `retainLumpcodeLogs`

- **`sweepSessions`**: skips `contextFinished` for `'context'` records whose `(lump, context, normalized(cwd))` matches an active followup record (followup close owns deleting them; `idle` past `maxIdleDays` still applies).
- **`runExecutor`**: wires `handoverToFollowup` as default `handoverFollowup`. For independent `lumpcode run` (`dueItemId === undefined`), checks `listLiveWorkerProcessLockHolders({ ..., process: 'supervisor' }).length === 0` directly and logs a warning noting the followup will not be relaunched or auto-closed until `lumpcode start`, or can be closed via `lumpcode followup-close <id>`.
- **`retainLumpcodeLogs`**: skips deleting `<id>.log` transcripts whose stem matches an active followup id.

## Technical approach

1. **`packages/apps/cli/src/consts.ts`**: add `FOLLOWUP_RESTART_BACKOFF_MS = 5_000`, `FOLLOWUP_RESTART_BACKOFF_MAX_MS = 5 * 60_000`, `FOLLOWUP_HEALTHY_AFTER_MS = 10 * 60_000`, `FOLLOWUP_INIT_TIMEOUT_MS = 5 * 60_000`, `FOLLOWUP_CLOSE_POLL_INTERVAL_MS = 5_000`.
2. **`packages/apps/cli/src/utils/killExecutionLeftovers/main.ts`**: extract shared `killTrackedCalls`.
3. **`packages/apps/cli/src/utils/workerLocks/main.ts`** and **`workspaceFileLock/main.ts`**: add `acquireFollowupRecordLock`, `acquireFollowupHostLock`, dead-PID cleanup for both, and `ENOENT` recovery in `tryAcquireWorkspaceFileLockOnce`.
4. **`packages/apps/cli/src/utils/followupRegistry/main.ts`** (new): implement `openFollowupRegistry` with lock-dir pruning.
5. **`packages/apps/cli/src/utils/followupHost/main.ts`** (new): implement `spawnFollowupHost`, `runFollowupHost`, `closeFollowupCleanup`, `requestFollowupClose`, `forceCloseFollowup`, `superviseFollowups`, `sweepClosedFollowups`, and `handoverToFollowup`.
6. **`packages/apps/cli/src/utils/internalEntry/spawn.ts`** and **`main.ts`**: add `'followup-host'` entry owning `process.exit` and crash handlers.
7. **`runExecutor`**, **`runWorkerSupervisor`**, **`orchestratorTick`**, **`sweepSessions`**, **`retainLumpcodeLogs`**: wire handover + supervisor check warning, `superviseFollowups`, `lsRemoteStartedAt` + `sweepClosedFollowups`, session protection, and transcript retention guard.

## Testing strategy

- **Unit (`packages/apps/cli`)**:
  - `followupRegistry`: CRUD, atomic writes, unknown fields preserved, corrupt file skipped, lock-dir pruning without `ENOENT` in concurrent `acquireWorkspaceFileLock` contenders.
  - Supervisor backoff: 5 s -> 10 s -> ... -> 5 min cap, 10 min uptime reset, identical for caught crashes and `SIGKILL`.
- **Integration with real git fixtures and detached hosts in `os.tmpdir()` (`packages/apps/cli`)**:
  - Handover: pushed and all-`notPushed` spawn detached host and keep worktree; throw/abort/`gitPushFailed`/zero contexts start none; independent `run` without live supervisor (including missing `state.json` or `desired: stopped`) logs the followup supervisor warning; Windows skips with warning.
  - Crash & signals: `SIGKILL` kills leftover calls and triggers supervisor exponential backoff keeping `once`/`state`/worktree; `SIGTERM` without `closeRequest` returns `'stopped'` without closing; unhandled listener rejection and 5-min init timeout (shortened in test) exit `1` and back off.
  - Dormant & deleted `discoveryBranch`: missing `followup` marks dormant until `origin/<discoveryBranch>` moves; deleted `origin/<discoveryBranch>` falls back to `workspacePath/.lumpcode` with warning.
  - Close convergence & slot safety: `closeRequest` with missing worktree + deleted `origin/<workBranch>`, or throwing `followup()`, still completes `closeFollowupCleanup`; closing with `'context'` sessions at `maxDiscoveryWorktrees: 1` completes with no self-deadlock.
  - `sweepClosedFollowups`: `startedAt >= lsRemoteStartedAt` is never closed as `'branchDeleted'`; unchanged `baseBranch` skips `refreshRemoteTrackingRefs`; `'merged'` and `'branchDeleted'` trigger full cleanup; `notPushed` contexts play no part; failed `ls-remote` closes nothing.
  - Sessions & retention: `sweepSessions` skips `contextFinished` while active followup holds `(lump, context, cwd)`; close deletes only sessions matching `normalized(cwd) === normalized(workspacePath)`; `retainLumpcodeLogs` preserves active `<id>.log`.
  - Worker lifecycle: `stop`, `stop --force`, and `restart` leave live hosts running; next `start` resumes management.

## Acceptance criteria

- Eligible dedicated runs (pushed or all-`notPushed`) write `followups/<id>.json`, spawn detached `followup-host`, keep the worktree, and warn on independent `run` when no live supervisor exists.
- `runFollowupHost` (under `locks/followupHosts/<id>/`, returning `FollowupHostOutcome` with `process.exit` / crash handlers solely in `followupHostEntry`) is the single lifecycle executor, and `superviseFollowups` is the sole backoff owner across all crash modes.
- Discovery slot config load uses `resolveWorkerCapacity`, preloads default `agent.command`, releases the slot before `followup` or `closeFollowupCleanup`, and falls back to `workspacePath/.lumpcode` when `origin/<discoveryBranch>` is gone.
- `sweepClosedFollowups` protects freshly pushed records via `lsRemoteStartedAt`, refreshes only moved `baseBranch` refs, and converges close even on deleted worktrees or throwing `followup()`.
- `sweepSessions` preserves active followups' context sessions, `closeFollowupCleanup` scopes deletion by `cwd`, `retainLumpcodeLogs` preserves active `<id>.log`, and empty per-id lock dirs prune without `ENOENT` races.
- No module outside `followupRegistry` writes/deletes `followups/` files; no module outside `killTrackedCalls` duplicates process-group / systemd-scope killing.
