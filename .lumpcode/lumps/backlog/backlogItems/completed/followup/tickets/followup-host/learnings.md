# Learnings

## Expected

From `desc.yml` (stages `testImpl`, `impl`, depends on `workspace-handover`) and `requirements.md`. Neither this ticket nor the `followup` parent has a `testPlan.md` or `expect.yml`. The testImpl stage writes skipped tests for the requirements' testing strategy:

- `followupRegistry`: CRUD, atomic writes, unknown fields kept, corrupt files skipped, and lock-dir pruning without `ENOENT` for concurrent contenders.
- Supervisor backoff: 5 s, then 10 s, and so on up to a 5 min cap, with a reset after 10 min of uptime. The same rules apply to every crash mode.
- Integration with real git fixtures and detached hosts: handover and the supervisor warning, crashes and signals, dormant records and a deleted `discoveryBranch`, close convergence and slot safety, `sweepClosedFollowups`, sessions and retention, and the worker lifecycle (`stop`, `stop --force`, `restart`).

## Landed

### testImpl stage

The marker commit does not exist yet. Every new test is `it.skip` / `describe.skip` / `describePosix.skip` with a `// followup-host: unskip in the impl stage.` comment. Modules that don't exist yet are loaded lazily behind local types (`/* @vite-ignore */` import), as `workspace-handover` did. Exports that don't exist yet on modules that do exist are reached through an `as unknown as {...}` cast on a namespace import.

New files:
- `packages/apps/cli/src/testing/followupHostProject.ts` (type-checked helper). `FollowupHostModuleForTest` pins the `followupHost` API. `loadFollowupHostModule()` loads it lazily. `createFollowupHostProject()` builds an executor project with lump `fl`, a `files` folder for markers, and raw `writeRecord` / `readRecord` helpers, so the tests don't depend on `followupRegistry`.
- `utils/followupRegistry/unit.test.ts` (10 tests): CRUD, atomic writes, unknown fields, corrupt or dot/tmp files, concurrent `update`, removal and pruning of `locks/followups/<id>/` and `locks/followupHosts/<id>/`, and a live host-lock folder that is kept. Also a record-lock contender that survives a `remove` prune.
- `utils/followupHost/runFollowupHost.integration.test.ts` (17 tests). Outcomes: `absent`, `busy`, and start (owner, `lastStartedAt`, `calls: []`, backoff left alone). `SIGTERM`, `SIGINT` and `SIGHUP` give `stopped`. Also covers:
  - the slot is free while `followup` runs (`maxDiscoveryWorktrees: 1`);
  - dormant marking and clearing, and a config load error giving `failed`;
  - `closeRequest` with no `followup` gives `closed`;
  - a throw without / with `closeRequest`, and the init timeout;
  - poll close and `SIGUSR1` close;
  - a missing worktree with a deleted `origin/<workBranch>`;
  - the deleted-`discoveryBranch` fallback warning;
  - `cwd`-scoped session deletion with no self-deadlock.
- `utils/followupHost/close.integration.test.ts` (6 tests):
  - `requestFollowupClose`: `SIGUSR1` to a live owner, the first reason wins, no signal to a reused pid.
  - `forceCloseFollowup`: kills the group only when `detached: true`; kills calls; clears the dead host lock file; converges with a dead owner.
- `utils/followupHost/superviseFollowups.integration.test.ts` (10 tests): the full 5 s → 300 s sequence, the same dead owner not counted twice, the 10 min reset, the `startedAt` fallback, `closeRequest` relaunching at once, dormant detection on the local ref and an unset `discoverySha`, an unreachable origin, a live owner or host lock skipped, leftover calls killed, a corrupt record skipped.
- `utils/followupHost/sweepClosedFollowups.integration.test.ts` (9 tests): `branchDeleted`, the snapshot race (`startedAt >= lsRemoteStartedAt`), `merged`, `notPushed` contexts ignored, records left alone, no refresh for an unchanged base, refresh for a moved base, a failed refresh that warns and skips, no pushed records.
- `utils/followupHost/handover.integration.test.ts` (3 tests): `handoverToFollowup` writes the record (pushed and `notPushed`) and spawns the host; a throwing spawn leaves no record. `spawnFollowupHost` starts a detached process group with JSON input on stdin and output to `worker.log`.
- `e2e/followup-host.test.ts` (3 tests):
  - H1: a real `lumpcode run` hands over and warns; deleting the work branch closes the followup under the worker.
  - H2: `kill -9` of the host leads to a supervisor relaunch with `backoff.attempts: 1`; `stop --force` and `restart` leave the host running.
  - H3: an unhandled rejection exits the host with code 1 and logs to `worker.log`.

Existing files extended:
- `testing/followupRecordFixtures.ts`: `deadOwnerForTest(n)` and `followupRecordForTest()` (a full v1 record).
- `utils/workerLocks/unit.test.ts`: 4 tests. The record lock waits per id, the host lock is fail mode, dead-pid cleanup covers `followups/*` and `followupHosts/*`, and a waiting `contextReservation` contender survives `rm -rf` of its lock dir (the `ENOENT` recovery).
- `utils/killExecutionLeftovers/integration.test.ts`: `killTrackedCalls`.
- `utils/sweepSessions/integration.test.ts`: an active followup keeps its finished context session when `(lump, context, normalized cwd)` match. A different cwd is taken, and `idle` still applies.
- `utils/retainLumpcodeLogs/unit.test.ts`: an active `<id>.log` is kept and deleted once the record is gone.
- `utils/internalEntry/unit.test.ts`: `followup-host` appears in the known entries; bad input exits 2; an absent record exits 0.
- `utils/orchestratorTick/integration.test.ts`: the tick requests `branchDeleted` and protects a fresh record; a failed `ls-remote` closes nothing.
- `utils/runExecutor/followupHandover.integration.test.ts`: the supervisor warning fires with no `state.json` or with `desired: stopped`. It does not fire with a live supervisor lock or with `dueItemId` set.

Checks: `npm run check-types` and `npm run lint` are clean. The touched unit/integration files show 65 passed and 73 skipped. The e2e file shows 3 skipped.

### impl stage

The marker commit does not exist yet; this is the working tree. All 73 skipped tests are unskipped.

New files (`packages/apps/cli/src/utils/`):
- `followupRegistry/main.ts`, `index.ts`: the `FollowupRecord` types and `openFollowupRegistry` (`create`, `read`, `list`, `update` under `locks/followups/<id>/`, `remove`). Writes go through `writeJsonFile` (temp file, then rename). `remove` deletes the file, then runs `rmdir` on both per-id lock folders, so a folder with a live holder's file stays.
- `followupHost/main.ts`: `runFollowupHost` and `FollowupHostOutcome`.
- `followupHost/loadConfig.ts`: `loadFollowupConfig`. It borrows a discovery slot sized by `resolveWorkerCapacity`, falls back to `workspacePath/.lumpcode`, preloads the default command, and always releases the slot.
- `followupHost/close.ts`: `closeFollowupCleanup`, `requestFollowupClose`, `forceCloseFollowup`, `pruneFollowupHostLockDir`.
- `followupHost/supervise.ts`: `spawnFollowupHost`, `superviseFollowups`, `nextFollowupBackoff`.
- `followupHost/sweep.ts`: `sweepClosedFollowups`.
- `followupHost/handover.ts`: `handoverToFollowup`.
- `followupHost/trackCalls.ts`: keeps `record.calls` current through `registry.update`.
- `followupHost/index.ts`.

Changed files:
- `consts.ts`: the five `FOLLOWUP_*` constants.
- `killExecutionLeftovers/main.ts`: `killTrackedCalls` is extracted, and `killExecutionLeftovers` now calls it.
- `workerLocks/main.ts`: adds `acquireFollowupRecordLock` (wait mode) and `acquireFollowupHostLock` (fail mode). `removeWorkerLocksHeldByDeadPid` now also walks `followups/*` and `followupHosts/*`.
- `workspaceFileLock/main.ts`: on `ENOENT`, `writeOwnLockFile` recreates `locksDir` and retries.
- `internalEntry/spawn.ts`, `main.ts`: the `followup-host` entry. It validates its input (exit 2), installs crash handlers that log and exit 1 (removed again when the entry returns), and maps outcomes to exit codes.
- `runExecutor/handover.ts`: `handoverToFollowup` is the default, and `lumpVariables` is passed through. Also the no-supervisor warning for an independent run.
- `runExecutor/main.ts`: records `lumpVariables` in the candidate.
- `runWorkerSupervisor/main.ts`: calls `superviseFollowups` after `cleanupWorkerLeftovers` when `desired === 'running'`.
- `orchestratorTick/main.ts`: sets `lsRemoteStartedAt = Date.now()` before `lsRemoteHeads`, then runs `sweepClosedFollowups` when it succeeds.
- `sweepSessions/main.ts`: skips `contextFinished` for a `(lump, context, normalized cwd)` held by a followup.
- `retainLumpcodeLogs/main.ts`: keeps `<id>.log` for active followup ids, read through `listProtectedFollowupWorktrees`.
- `followupWorktree/main.ts`: exports `normalizeWorktreePath`.
- `utils/index.ts` exports `followupRegistry`. The `workerPaths` doc comment changed.

Test files changed beyond unskipping:
- `runExecutor/followupHandover.integration.test.ts`: the test marked for deletion is deleted.
- `internalEntry/unit.test.ts`: the known-entries regex ends in `followup-host`.
- `sweepClosedFollowups.integration.test.ts`: `mergeMarkerElsewhere` clones with `-b main`. The bare fixture remote's `HEAD` names `master` when `init.defaultBranch` is unset, so the clone had no `main`.

Checks:
- `npm run check-types` and `npm run lint` are clean.
- `npm run test -w=@lumpcode/cli`: 234 files and 1908 tests pass.
- `e2e/followup-host.test.ts`: H1, H2 and H3 pass on the built bundle.
- `npm run test:e2e:ci -w=@lumpcode/cli`: 18 files pass and 1 is skipped (76 tests pass, 1 skipped).

## Gap

### testImpl stage

- No test for the Windows skip. That warning already landed in `workspace-handover` (`handoverFollowupBestEffort`), and faking `process.platform` mid-run is unreliable (same reason as that ticket).
- `runWorkerSupervisor` calling `superviseFollowups` on each pass is covered only by e2e H2. There is no in-process supervisor test because `RunWorkerSupervisorInput` has no host-spawn seam.
- `onClose` handler order, throws, and the `--force` skip are not asserted. The `followup(input)` surface that registers handlers belongs to `followup-api`.

### impl stage

- The `followup(input)` that `runFollowupHost` passes is minimal: `workspacePath`, `signal`, `isClosed`, `onClose`, `close`. In `closeFollowupCleanup`, `drain` does nothing and `scopeEnds` is empty. `lock()` and its `AsyncLocalStorage`, `once`, `state` and agents come in `followup-api` (`createFollowupInput`), which plugs into `FollowupCloseHooks`.
- The default `agent.command` is preloaded into `LoadedFollowupConfig.defaultCommandModule`, but nothing uses it until `followup-api`.
- The no-supervisor warning checks only for a live `locks/supervisor/` holder. It does not read `state.json`, which covers the missing-state and `desired: stopped` cases. It lives in `runExecutor/handover.ts`, not `main.ts`, because `main.ts` hit the 300-line `max-lines` limit.
- The lazy `loadFollowupHostModule()` / `loadModules()` helpers in the tests are kept (not replaced by static imports), to keep test edits minimal.

## Adjustments

testImpl stage: these are API shapes the tests pin where the requirements leave them open. Impl matches them:
- `runFollowupHost` takes injectable `signals` (an EventEmitter, like `EntryIo.signals`), `followupInitTimeoutMs` and `closePollIntervalMs`. Emitting real `SIGUSR1` on the vitest process would start Node's inspector, so the in-process tests never send real signals to `process.pid`.
- `superviseFollowups` takes `now` and `spawnFollowupHost`. `nextRelaunchAt` is computed from detection time (`now + delay`). `backoff.lastDeadOwner` is the owner that was just detected dead.
- `sweepClosedFollowups` takes `remoteHeads` and `lsRemoteStartedAt` directly.
- `handoverToFollowup` takes an extra `spawnFollowupHost`.
- `spawnFollowupHost` takes `entryScript`.
- Registry `update(id, mutate)` returns `undefined` for a missing record.
- The existing test "removes the worktree as today when no handoverFollowup is given" contradicts the new default, so it is marked `// followup-host: delete in the impl stage`. The existing unknown-entry assertion in `internalEntry/unit.test.ts` lists the current entries ending in `)`, so impl must update it once `followup-host` is added.

Impl stage:
- `registry.remove` does not take the record lock. Taking it deadlocks a contender that already waits on that lock (the pruning test). An `update` racing a `remove` could bring a removed record back. Close runs `remove` last, under the host lock, so that race does not occur in practice.
- A deleted `origin/<discoveryBranch>` is detected from `ensureDiscoveryWorktreeLatest`'s `not found on origin` failure. There is no extra `ls-remote`.
- A stop signal returns `stopped` even when a `closeRequest` is set. The supervisor then relaunches at once and the close runs then.
- `forceCloseFollowup` returns `Success<'closed' | 'absent'> | Failure<string>`. It fails when another live runner holds the host lock. `requestFollowupClose` returns the updated record.
- `lastDeadOwner` stores only `{ pid, startId }`, without `detached`, as the supervisor test's `toEqual` requires.

## Review

Problems found and fixed in the working tree:
- **A removed record could come back** (implementation error). `registry.remove` deleted `<id>.json` without the record lock. An `update` that had already read the record then wrote it back after the delete. The host's own call tracker (`trackCalls.ts`) is still running during `closeFollowupCleanup`, so a call that ends while `killTrackedCalls` runs could resurrect the record. A racing `requestFollowupClose` could do the same. Fix: `remove` now deletes under `withRecordLock` and prunes the lock folders after releasing it. The impl-stage adjustment said that taking the lock deadlocks the pruning-contender test. It does not: that test still passes. New test: `followupRegistry/unit.test.ts` "an update racing a remove never brings the removed record back" (fails without the fix).
- **`isClosed()` stayed false until `followup()` returned** (implementation error; spec step 7 says "marks closed immediately when `closeRequest` appears"). `markClosed` only ran after `followup` resolved. Fix: `runFollowup` now calls `hooks.markClosed` once `closeRequested` resolves. New test: `runFollowupHost.integration.test.ts` "isClosed() turns true as soon as the closeRequest is seen, while followup() still runs" (fails without the fix).
- **The supervisor could wipe a new host's live `calls`** (implementation error). `superviseOne` checks the host lock and owner liveness, kills the dead owner's calls, then sets `calls: []`. A host that starts in that window and has already tracked calls would lose them, and they would leak if it crashed later. Fix: the clear now applies only when `current.owner` is still the owner seen in the list. No test: there is no seam between the list and the update, so the interleaving can't be forced deterministically.
- **SIGUSR1 could hit a host with no listener** (implementation error). `runFollowupHost` removed its SIGUSR1 listener before flushing the tracker and releasing the host lock, while the record still names its pid as owner. A `requestFollowupClose` landing in that window starts Node's inspector instead of being ignored. Fix: the listener is now removed last in `finally`. No test: sending a real SIGUSR1 to the vitest process would start its inspector.

Checked and found sound:
- Host lock (fail mode) gives at most one runner per id. Concurrent spawns from the handover and the supervisor end `busy`.
- A crash between `create` and spawn in the handover leaves an unowned record. The supervisor launches it at once (no `backoff`).
- `kill -9` of the host: the dead owner differs from `lastDeadOwner`, so it is counted exactly once. The `startId` re-check protects reused pids in `requestFollowupClose`, `killOwner` and `killTrackedCalls`.
- A stop signal with a `closeRequest` set returns `stopped`; the supervisor relaunches at once and the close then converges (ambiguous spec; the choice fits "closeRequest ignores backoff").
- The discovery slot is released in `finally` before `followup` or the close runs. The session deletion's own slot cannot deadlock (test at `maxDiscoveryWorktrees: 1`).
- Snapshot race: `lsRemoteStartedAt` is taken before `ls-remote`, and a record with `startedAt >= lsRemoteStartedAt` is never closed as `branchDeleted` (tested). A failed `ls-remote` skips the sweep.
- The base branch is refreshed only when its sha moved or its tracking ref is missing. A failed refresh skips that base's records.
- No module outside `followupRegistry` writes `followups/` (`followupWorktree` only reads it). Process-group and scope killing of calls lives only in `killTrackedCalls`.
- `sweepSessions` and `retainLumpcodeLogs` read records without the record lock, so the leaf-lock rule holds. Close deletes only sessions whose normalized cwd is the workspace.
- `ENOENT` recovery in `writeOwnLockFile` keeps contenders alive across pruning (tested).
- The no-supervisor warning checks live `supervisor` lock holders directly, as the spec words it. That also covers a missing `state.json` and `desired: stopped`.
- Cosmetic only: `sweepClosedFollowups` labels the git lock with `records[0].lumpName` for every base branch. Left as is.
- Simplified: `nextFollowupBackoff` was exported but used only inside `supervise.ts`, so the export is gone. No other abstraction is worth removing: `localTrackingSha` is shared by the supervisor and the sweep.
