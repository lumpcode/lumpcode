# Requirements: Followup host, registry, and lifecycle (`followup-host`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **30** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `workspace-handover` |
| **Packages** | `@lumpcode/cli` (primary: `followupRegistry`, `followupHost`, `internalEntry`, `workerLocks`, `workspaceFileLock`, `runExecutor`, `runWorkerSupervisor`, `runOrchestratorTick`, `sweepSessions`, `retainLumpcodeLogs`, shared `killTrackedCalls`). `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/recipes` stay unchanged |

Implements umbrella decisions 2, 3, 4, 5, 6, 7, 14, 15, and 21 from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

A followup must outlive `lumpcode run` and its executor, survive process crashes and worker restarts, reload its lump config from `origin/<discoveryBranch>` on start/relaunch, and clean up all resources (sessions, worktree, local branch, tracked child processes, record) when its pushed branch merges or is deleted or when closed explicitly. None of this process, record, backoff, or closed-branch lifecycle exists yet.

## Goals

1. Persist one atomic JSON job record per followup under `~/.lumpcode/workers/<project>/followups/<id>.json` as the single desired state, with per-id leaf record and host locks.
2. Adopt a **single-reconciler model**: `runFollowupHost` (guarded by `locks/followupHosts/<id>/`) is the sole lifecycle executor for starting and closing; `superviseFollowups` (30 s, strictly no network) is the sole owner of relaunch and backoff (including `SIGKILL`/OOM).
3. Load the lump config on host start/relaunch by borrowing a discovery worktree slot (`ensureDiscoveryWorktreeLatest`, `poolSize` from `resolveWorkerCapacity`), preloading default `agent.command`, and always releasing the slot in `finally` before calling `followup` or close cleanup (falling back to `workspacePath/.lumpcode` when `origin/<discoveryBranch>` was deleted).
4. Detect closed pushed branches in `runOrchestratorTick` (30 s, reusing `ls-remote --heads origin`, guarding `'branchDeleted'` with `startedAt < lsRemoteStartedAt`, and refreshing `baseBranch` only when its remote sha changed).
5. Implement a crash-resilient, always-converging close sequence (`closeRequest` + `SIGUSR1` + 5 s poll, `SIGTERM` restartable without closing, `FOLLOWUP_INIT_TIMEOUT_MS = 5 min`, `cwd`-scoped session deletion, `sweepSessions` protection, empty lock-dir pruning, and `retainLumpcodeLogs` transcript protection).

## Non-goals

- Implementing the full `FollowupInput` authoring surface (`contexts.ofCommit`, `lock`, `git`, `once`, `state`, `lump-plan`, transcript formatting): handled in `followup-api`. This ticket defines the host runner seam (`runFollowupHost`) and executes the config's `followup` function through a pluggable input builder.
- User CLI commands `followup-list` and `followup-close` (handled in `followup-commands`, reusing `runFollowupHost` and `forceCloseFollowup` owned by this ticket).
- Running followups on Windows (warns and skips) or in shared mode (handled in `followup-api`).
- Regular CLI commands relaunching dead hosts (only the project supervisor relaunches dead hosts).

## User stories / use cases

- As a worker operator, killing a followup host with `SIGKILL` causes the supervisor to kill its leftover child processes and relaunch the host with exponential backoff (5 s to 5 min, reset after 10 min uptime) while keeping the worktree, `once`, and `state`.
- As a worker operator, running `lumpcode stop`, `lumpcode stop --force`, or `lumpcode restart` leaves running followup hosts alive; `lumpcode start` resumes relaunch and closed-branch sweeps.
- As a worker operator, merging or deleting a pushed branch causes the next orchestrator tick (within 30 s) to trigger closure, run `onClose` handlers, delete that workspace's context sessions, remove the worktree and local branch, and delete the record.

## Proposed behavior and UX

### Followup record and locks (canonical owner: `packages/apps/cli/src/utils/followupRegistry/main.ts`)

Single canonical owner of reading, writing, locking, listing, and deleting `~/.lumpcode/workers/<project>/followups/<id>.json`. No other module may write or delete followup record files directly.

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
  /** Written by the host on start; read by `superviseFollowups` to compute uptime and backoff. */
  lastStartedAt?: string;
  calls: ExecutorLeftovers['calls'];
  closeRequest?: { reason: FollowupCloseReason; requestedAt: string };
  dormant?: { since: string; discoverySha?: string };
  /** Solely owned and updated by `superviseFollowups`. */
  backoff?: { attempts: number; nextRelaunchAt: string; lastDeadOwner?: ProcessOwner };
};
```

- **Locks (`packages/apps/cli/src/utils/workerLocks/main.ts`)**:
  - `acquireFollowupRecordLock({ globalConfigFolderPath, projectName, followupId })`: `locks/followups/<id>/` (wait mode). **Leaf lock**: never acquire `discoveryWorktreeSlots`, `gitCommonDir`, or `sessions` while holding it.
  - `acquireFollowupHostLock({ globalConfigFolderPath, projectName, followupId })`: `locks/followupHosts/<id>/` (fail mode). Guarantees at most one active runner (detached host, dead-host `followup-close`, or `--force` close) per followup id.
  - `removeWorkerLocksHeldByDeadPid` includes `followups/*` and `followupHosts/*`.
- **Operations on `openFollowupRegistry({ globalConfigFolderPath, projectName, logger })`**:
  - `create(record)`: writes `<id>.json` atomically (`writeJsonFile` via tmp + rename) under `acquireFollowupRecordLock`.
  - `read(id)`: returns `FollowupRecord | undefined` (preserves unknown fields on update).
  - `list()`: lists all valid `*.json` records (warns and skips corrupt files without deleting them).
  - `update(id, updater)`: read-modify-write under `acquireFollowupRecordLock`; returns `undefined` if the record was already removed.
  - `remove(id)`: deletes `<id>.json` under `acquireFollowupRecordLock` (idempotent on `ENOENT`), then best-effort removes the empty `locks/followups/<id>/` and `locks/followupHosts/<id>/` directories once locks are released so empty per-id directories do not accumulate.
- **Race-free lock-dir pruning (`packages/apps/cli/src/utils/workspaceFileLock/main.ts`)**: update `tryAcquireWorkspaceFileLockOnce` so an `ENOENT` on `fs.writeFile` (caused by another process pruning an empty lock dir while a contender slept between retries) recreates `locksDir` via `fs.mkdir(locksDir, { recursive: true })` and retries cleanly instead of throwing.

### Detached host (`internalEntry`: `'followup-host'`) and single lifecycle runner (`runFollowupHost`)

Add `'followup-host'` to `InternalEntryName` in `packages/apps/cli/src/utils/internalEntry/` (`spawn.ts` and `main.ts`):
- Stdin payload: `{ followupId: string; projectRoot: string; globalConfigFolderPath: string; projectName: string; verbose?: boolean }`.
- Spawned detached (`detached: true`, own process group, stdio redirected to `worker.log` for uncaught errors, `unref()`).
- Process-level `unhandledRejection` / `uncaughtException` handlers and `process.exit` live **solely** in `followupHostEntry` (`internalEntry/main.ts`), never inside `runFollowupHost`, so inline callers (`followup-close --json`) can invoke `runFollowupHost` without terminating the CLI process before output flushes. `followupHostEntry` passes `detached: true` to `runFollowupHost` and maps its returned outcome (`'closed' | 'busy' | 'absent' | 'dormant' | 'stopped'` -> exit `0`; `'failed'` -> exit `1`).
- Host lifecycle (`runFollowupHost` in `packages/apps/cli/src/utils/followupHost/main.ts`, canonical owner of host startup, close signalling, and close cleanup):
  - Returns `Promise<FollowupHostOutcome>` where `FollowupHostOutcome = 'closed' | 'busy' | 'absent' | 'dormant' | 'stopped' | 'failed'`, always removing its own signal listeners, timers, and host lock in `finally`.
  1. Read record; return `'absent'` if absent.
  2. Acquire `acquireFollowupHostLock` (fail mode); if busy, log and return `'busy'`.
  3. Update `record.owner = { pid: process.pid, startId, detached: input.detached === true }`, `record.lastStartedAt = now`, and `record.calls = []` via `followupRegistry.update` (host never writes `record.backoff`).
  4. Call `ensureFollowupWorktree` (from `workspace-handover`, passing `closing: record.closeRequest !== undefined`) to relock existing worktree or recreate missing worktree with `copyEnvFiles` and `refreshCommand`. When `record.closeRequest` is set and the worktree is missing because `origin/<workBranch>` was deleted, `ensureFollowupWorktree` returns `{ recreated: false, missing: true }` and close continues without failing.
  5. Load lump config (strictly releasing any discovery slot in `finally` **before** calling `followup` or `closeFollowupCleanup`, preventing discovery-slot self-deadlock with `deleteSessionsOutOfProcess`):
     - Compute `poolSize` via `resolveWorkerCapacity({ state, localConfig })` (reading `state.json` + `localConfig`).
     - Borrow a discovery worktree slot via `ensureDiscoveryWorktreeLatest` for `origin/<record.discoveryBranch>`.
     - If `origin/<record.discoveryBranch>` no longer exists on `origin` and `workspacePath` exists on disk, fall back to loading `config.ts` from `workspacePath/.lumpcode` (logging a warning) so `feature/*` coordinators can still relaunch after their branch merges and call `close()`.
     - While holding the slot (or in fallback `workspacePath`), call `getJsConfigFromLumpName` + `applyLumpConfigDefaults`, capture current `origin/<record.discoveryBranch>` sha (when available), and **preload default `agent.command`** into the command module map so it is loaded before the slot is released. Release the slot in `finally`.
     - **After slot release**:
       - If config load failed: if `record.closeRequest` is set, log a warning, run `closeFollowupCleanup` **without** `onClose` handlers, and return `'closed'`; otherwise log error to `worker.log` and return `'failed'`.
       - If loaded config has no `followup` function (`typeof jsConfig.followup !== 'function'`): if `record.closeRequest` is set, log a warning, run `closeFollowupCleanup` **without** `onClose` handlers, and return `'closed'`; otherwise log warning, set `record.dormant = { since: now, discoverySha }`, keep workspace/sessions/`once`/`state`, and return `'dormant'`.
  6. Clear `record.dormant` via `followupRegistry.update`.
  7. Subscribe to `onLiveStepIsolationChange` to keep `record.calls` updated **strictly via `followupRegistry.update`** (read-modify-write under the record lock, serialized in-process, never overwriting `closeRequest`, `once`, or `state`).
  8. Register signal and close-poll watchers (no `fs.watch` on the record file, since atomic rename invalidates inodes):
     - `SIGTERM` / `SIGINT` / `SIGHUP`: abort the host's `AbortController` (stopping in-flight calls cleanly), flush `calls`, and return `'stopped'` **without** running `onClose` or removing worktree/record when `record.closeRequest` is absent (so reboot or external restart relaunches cleanly).
     - `SIGUSR1` + a lightweight **5 s fallback poll** (`FOLLOWUP_CLOSE_POLL_INTERVAL_MS = 5_000`, injectable for tests) reading `registry.read(id)`: when `record.closeRequest` is present, mark closed immediately and schedule `closeFollowupCleanup` once `followup` resolves normally and active `lock()` / in-flight calls drain.
  9. Invoke `jsConfig.followup(input)` with a `FOLLOWUP_INIT_TIMEOUT_MS` (**5 min**, injectable for tests) startup deadline:
     - If `followup` does not return within 5 min: log a clear error (`followup() did not return within 5 minutes; register listeners and return instead of awaiting forever`) and return `'failed'`.
     - If `followup` rejects/throws:
       - If `record.closeRequest` is already set: log a warning, **still proceed to `closeFollowupCleanup`** (running any `onClose` handlers already registered before the throw), and return `'closed'` so close always converges.
       - Otherwise: log error to `worker.log`, do **not** run `onClose`, preserve record/workspace/`once`/`state`, and return `'failed'`.
     - If `followup` resolves normally and closure is already requested (`close()` called during `followup`, or `record.closeRequest` already set): run `closeFollowupCleanup` and return `'closed'`.
     - If `followup` resolves normally and closure is NOT yet requested: stay alive (waiting on `close()`, `SIGUSR1`/5 s poll, or `SIGTERM`) until closed or terminated.

### Close sequence (canonical owner: `closeFollowupCleanup` in `followupHost`)

Shared by live-host close, dead-host close (`runFollowupHost`), and `--force` close (`forceCloseFollowup`). Always runs **after** any discovery slot has been released:

1. Mark closed (`isClosed()` returns `true`; `git` refuses writes to pushed branch; new `lock()` entries refused).
2. Exit `lock`'s `AsyncLocalStorage` context and wait for any active `lock()` section and in-flight `agent`/`shell` calls to drain (skipped in `--force`).
3. Run registered `onClose({ reason })` handlers in registration order (when handlers are loaded and not `--force`). If a handler throws, log error to `worker.log` and continue remaining handlers and cleanup.
4. End all ephemeral agent scopes (`onScopeEnd`, provided by `followup-api`).
5. Delete `lifespan: 'context'` sessions belonging to this followup's workspace only: call `openSessionRegistry().take(...)` matching `record.lumpName`, `context.name` in `record.contexts`, **and `normalized(session.cwd) === normalized(record.workspacePath)`** (never deleting another run's session for a re-run or `notPushed` context). Only call `deleteSessionsOutOfProcess` when `taken.length > 0`.
6. Remove worktree and local branch via `removeFollowupWorktree` (skipped cleanly if worktree is already absent).
7. Kill any remaining tracked `record.calls` via shared `killTrackedCalls` (extracted from `killExecutionLeftovers` so executors and followup hosts share one kill helper).
8. Remove the followup record (`registry.remove(id)`, which also prunes empty `locks/followups/<id>/`) **last**.
9. Release host lock (and prune empty `locks/followupHosts/<id>/`) and exit `0`.

### External close signalling & `--force` (`requestFollowupClose`, `forceCloseFollowup` in `followupHost`)

- `requestFollowupClose`: atomically writes `closeRequest: { reason, requestedAt }` to the record (keeping any existing `closeRequest`). If `record.owner` is live (`isOwnerProcessLive`), sends `SIGUSR1` (re-checking `pid + startId`, matching `signalWorkerLockHolder`).
- `forceCloseFollowup`: writes `closeRequest: { reason: 'closed', requestedAt }`; if `record.owner` is live (re-checking `pid + startId`), sends `SIGKILL` to `-owner.pid` **only when `owner.detached === true`** and always sends `SIGKILL` to `owner.pid` (so an inline `followup-close` host whose `pid !== pgid` is reliably killed without touching sibling processes), kills `record.calls` via `killTrackedCalls`, cleans dead host lock files, acquires `acquireFollowupHostLock` (fail mode, retrying briefly until dead lock clears), and runs `closeFollowupCleanup` skipping `onClose` handlers.

### Supervisor integration (`runWorkerSupervisor`, every 30 s, no network, sole backoff owner)

On every pass when `desired === 'running'`, after `cleanupWorkerLeftovers`, calls `superviseFollowups`:
1. Lists all followup records.
2. Skips any record that has a live holder in `locks/followupHosts/<id>/` (`listLiveWorkerLockHolders`) **or** whose `record.owner` is live (`isOwnerProcessLive`).
3. For each dead/unowned record:
   - Kills leftover `record.calls` via `killTrackedCalls` and clears `record.calls` via `followupRegistry.update`.
   - If `record.closeRequest` is set: spawns `followup-host` immediately (ignoring `dormant` and `backoff`) to complete close cleanup.
   - Else if `record.dormant` is set: checks local `refs/remotes/origin/<discoveryBranch>` sha (`git rev-parse --verify --quiet`, strictly local, zero network). If different from `record.dormant.discoverySha` (or `discoverySha` absent), clears `dormant` and spawns `followup-host`; otherwise skips.
   - Else (**supervisor-owned exponential backoff**, handles caught errors, `SIGKILL`, and OOM uniformly):
     - If `record.owner` is new since `record.backoff?.lastDeadOwner` (a launch died): compute `uptimeMs = now - Date.parse(record.lastStartedAt ?? record.startedAt)`. If `uptimeMs >= FOLLOWUP_HEALTHY_AFTER_MS` (10 min), set `attempts = 1` (`delay = 5 s`); else increment `attempts` and compute `delay = min(5 s * 2^(attempts - 1), 5 min)`. Persist `record.backoff = { attempts, nextRelaunchAt: now + delay, lastDeadOwner: record.owner }`.
     - If `now >= Date.parse(record.backoff.nextRelaunchAt)` (or no prior launch), spawn `followup-host`.

`stop`, `stop --force`, and `restart` do not touch followup hosts.

### Orchestrator tick integration (`runOrchestratorTick`, every 30 s)

- Capture `lsRemoteStartedAt = Date.now()` **before** `lsRemoteHeads()` runs.
- After `lsRemoteHeads()` succeeds, calls `sweepClosedFollowups` (passing `remoteHeads: state.remoteShas`, `lsRemoteStartedAt`):
  1. Lists all followup records with `pushed === true` and `closeRequest === undefined`. Returns immediately if none.
  2. For each distinct `baseBranch` among those records, compares `remoteHeads.get(baseBranch)` against local `refs/remotes/origin/<baseBranch>` (`git rev-parse --verify --quiet`). Calls `refreshRemoteTrackingRefs` **only** for `baseBranch` values whose remote sha actually changed (or whose local tracking ref is missing). On refresh error for a `baseBranch`, logs warning and skips records on that `baseBranch` for this tick.
  3. For each record, computes `getContextStatuses({ projectRoot, lumpName, baseBranch, contextNames: pushedContextNames, skipRefresh: true })`:
     - Every pushed context is `'finished'` -> `requestFollowupClose({ id, reason: 'merged' })`.
     - Else if `!remoteHeads.has(record.workBranch)` **and `Date.parse(record.startedAt) < lsRemoteStartedAt`** -> `requestFollowupClose({ id, reason: 'branchDeleted' })`. (Records created at or after `lsRemoteStartedAt` wait for the next tick so a freshly pushed followup is never killed by an older `ls-remote` snapshot.)
     - Contexts with `pushed === false` play no part.

### `sweepSessions`, `runExecutor`, and `retainLumpcodeLogs` integration

- **`sweepSessions`**: reads active followup records from `openFollowupRegistry` and skips `contextFinished` deletion for any `'context'` session whose `(lump, context, normalized(cwd))` matches an active followup record (followup close owns deleting it; `idle` past `maxIdleDays` still applies).
- **`runExecutor`**: wires `handoverToFollowup` as the default `handoverFollowup` (creates initial `FollowupRecord`, spawns detached `followup-host`, returns `success({ handedOver: true })`). When `runExecutor` runs for an independent `lumpcode run` (`dueItemId === undefined`), checks `(await listLiveWorkerProcessLockHolders({ globalConfigFolderPath, projectName, process: 'supervisor' })).length === 0` directly (not `workerNotRunningWarning`, which returns `undefined` when `state.json` is absent or `desired: stopped`) and logs a dedicated warning noting the followup will not be relaunched or auto-closed until `lumpcode start`, or can be closed via `lumpcode followup-close <id>`.
- **`retainLumpcodeLogs`**: queries active followup ids from `openFollowupRegistry` and skips deleting any transcript `<id>.log` whose stem matches an active followup id.

## Technical approach

1. **`packages/apps/cli/src/consts.ts`**: add `FOLLOWUP_RESTART_BACKOFF_MS = 5_000`, `FOLLOWUP_RESTART_BACKOFF_MAX_MS = 5 * 60_000`, `FOLLOWUP_HEALTHY_AFTER_MS = 10 * 60_000`, `FOLLOWUP_INIT_TIMEOUT_MS = 5 * 60_000`, `FOLLOWUP_CLOSE_POLL_INTERVAL_MS = 5_000`.
2. **`packages/apps/cli/src/utils/killExecutionLeftovers/main.ts`**: extract shared `killTrackedCalls({ label, calls, logger })`.
3. **`packages/apps/cli/src/utils/workerLocks/main.ts`** and **`packages/apps/cli/src/utils/workspaceFileLock/main.ts`**: add `acquireFollowupRecordLock`, `acquireFollowupHostLock`, include `followups` / `followupHosts` in `removeWorkerLocksHeldByDeadPid`, and recover from `ENOENT` in `tryAcquireWorkspaceFileLockOnce` by recreating `locksDir` and retrying.
4. **`packages/apps/cli/src/utils/followupRegistry/main.ts`** (new): implement `openFollowupRegistry` (including pruning empty per-id lock dirs on `remove`).
5. **`packages/apps/cli/src/utils/followupHost/main.ts`** (new): implement `spawnFollowupHost`, `runFollowupHost`, `closeFollowupCleanup`, `requestFollowupClose`, `forceCloseFollowup`, `superviseFollowups`, `sweepClosedFollowups`, and `handoverToFollowup`.
6. **`packages/apps/cli/src/utils/internalEntry/spawn.ts`** and **`main.ts`**: add `'followup-host'` internal entry.
7. **`packages/apps/cli/src/utils/runExecutor/main.ts`**: wire `handoverToFollowup` + `workerNotRunningWarning` for independent `run` without live supervisor.
8. **`packages/apps/cli/src/utils/runWorkerSupervisor/main.ts`**: invoke `superviseFollowups` on each pass.
9. **`packages/apps/cli/src/utils/orchestratorTick/main.ts`**: capture `lsRemoteStartedAt` before `lsRemoteHeads()` and invoke `sweepClosedFollowups`.
10. **`packages/apps/cli/src/utils/sweepSessions/main.ts`** and **`packages/apps/cli/src/utils/retainLumpcodeLogs/main.ts`**: protect active followups' context sessions (`contextFinished`) and transcripts (`<id>.log`).

## Testing strategy

- **Unit (`packages/apps/cli`)**:
  - `followupRegistry`: create/read/list/update/remove, atomic writes, unknown-field preservation, corrupt file skipped with warning, empty per-id lock dirs pruned on `remove` without causing `ENOENT` in a concurrent `acquireWorkspaceFileLock` contender.
  - Supervisor backoff calculation: 5 s -> 10 s -> ... -> 5 min cap, reset after 10 min uptime, applies identically to caught crashes and `SIGKILL`.
- **Integration with real git fixtures and real detached child processes in `os.tmpdir()` (`packages/apps/cli`)**:
  - Executor handover: eligible run (pushed and all-`notPushed`) creates record, spawns detached host, keeps worktree; workflow throw/abort/`gitPushFailed`/zero ran contexts starts no host; independent `run` without a live supervisor (including when `state.json` is absent or `desired: stopped`) logs the followup supervisor warning; Windows skips with warning.
  - Crash & relaunch: `SIGKILL` live host -> `superviseFollowups` kills leftover calls and computes/applies exponential backoff before relaunch; record `id`, `once`, `state`, and worktree survive.
  - `SIGTERM` without `closeRequest`: host exits cleanly without running `onClose` or removing worktree/record; supervisor relaunches it.
  - Unhandled rejection inside async listener & 5-min init timeout (shortened in test): host logs error, releases host lock, exits `1`, supervisor applies backoff.
  - Dormant config & deleted `discoveryBranch`: missing `followup` marks record dormant until `origin/<discoveryBranch>` changes; deleted `origin/<discoveryBranch>` falls back to `workspacePath/.lumpcode` with a warning.
  - Close convergence: `closeRequest` set with missing worktree + deleted `origin/<workBranch>`, or throwing `followup()` while `closeRequest` is set -> host still runs `closeFollowupCleanup` and removes record instead of looping forever.
  - Discovery-slot release order: closing a followup with `'context'` sessions when `maxDiscoveryWorktrees: 1` completes immediately with no self-deadlock.
  - `ls-remote` snapshot race & conditional refresh: a record with `startedAt >= lsRemoteStartedAt` is NOT closed as `'branchDeleted'`; unchanged `baseBranch` skips `refreshRemoteTrackingRefs`.
  - Session protection & `cwd` scoping: `sweepSessions` skips `contextFinished` while an active followup holds `(lump, context, cwd)`; closing Run 1's followup deletes only sessions matching Run 1's `workspacePath`, leaving Run 2's live session intact.
  - `stop`, `stop --force`, `restart` leave a live followup host running; next `start` resumes management.
  - `retainLumpcodeLogs` preserves `<id>.log` older than `maxAgeDays` while followup record `<id>` exists, and deletes it once the record is gone.

## Acceptance criteria

- An eligible dedicated run (pushed or all-`notPushed`) with `followup` writes `~/.lumpcode/workers/<project>/followups/<id>.json`, spawns a detached `followup-host` process, and hands over the worktree (warning if no supervisor is running on independent `run`).
- `runFollowupHost` (guarded by `locks/followupHosts/<id>/`, returning `FollowupHostOutcome` with `process.exit` and global crash handlers solely in `followupHostEntry`) is the sole lifecycle executor, and `superviseFollowups` is the sole backoff owner (5 s to 5 min, reset after 10 min uptime, covering caught errors, `SIGKILL`, OOM, and 5-min init timeout); `stop`, `stop --force`, and `restart` leave live hosts running.
- Host config load borrows a discovery slot (`poolSize` from `resolveWorkerCapacity`), preloads default `agent.command`, always releases the slot before calling `followup` or `closeFollowupCleanup`, and falls back to `workspacePath/.lumpcode` when `origin/<discoveryBranch>` is gone.
- Orchestrator tick `sweepClosedFollowups` never closes a freshly pushed followup (`startedAt >= lsRemoteStartedAt`) as `'branchDeleted'`, skips `refreshRemoteTrackingRefs` when `baseBranch` sha is unchanged, and triggers `'merged'` / `'branchDeleted'` close via `closeRequest` + `SIGUSR1` (with 5 s fallback poll in the host).
- Close always converges even if `origin/<workBranch>` is deleted or `followup()` throws while `closeRequest` is set; `sweepSessions` never deletes an active followup's `'context'` sessions on `contextFinished`; `closeFollowupCleanup` deletes only sessions matching `normalized(cwd) === normalized(workspacePath)` and removes empty per-id lock dirs on record delete.
- No module outside `followupRegistry` writes or deletes files under `followups/`; no module outside `killTrackedCalls` duplicates process-group / systemd-scope killing.
