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

## Gap

- No test for the Windows skip. That warning already landed in `workspace-handover` (`handoverFollowupBestEffort`), and faking `process.platform` mid-run is unreliable (same reason as that ticket).
- `runWorkerSupervisor` calling `superviseFollowups` on each pass is covered only by e2e H2. There is no in-process supervisor test because `RunWorkerSupervisorInput` has no host-spawn seam.
- `onClose` handler order, throws, and the `--force` skip are not asserted. The `followup(input)` surface that registers handlers belongs to `followup-api`.

## Adjustments

These are API shapes the tests pin where the requirements leave them open. Impl should match them or update the tests:
- `runFollowupHost` takes injectable `signals` (an EventEmitter, like `EntryIo.signals`), `followupInitTimeoutMs` and `closePollIntervalMs`. Emitting real `SIGUSR1` on the vitest process would start Node's inspector, so the in-process tests never send real signals to `process.pid`.
- `superviseFollowups` takes `now` and `spawnFollowupHost`. `nextRelaunchAt` is computed from detection time (`now + delay`). `backoff.lastDeadOwner` is the owner that was just detected dead.
- `sweepClosedFollowups` takes `remoteHeads` and `lsRemoteStartedAt` directly.
- `handoverToFollowup` takes an extra `spawnFollowupHost`.
- `spawnFollowupHost` takes `entryScript`.
- Registry `update(id, mutate)` returns `undefined` for a missing record.
- The existing test "removes the worktree as today when no handoverFollowup is given" contradicts the new default, so it is marked `// followup-host: delete in the impl stage`. The existing unknown-entry assertion in `internalEntry/unit.test.ts` lists the current entries ending in `)`, so impl must update it once `followup-host` is added.
