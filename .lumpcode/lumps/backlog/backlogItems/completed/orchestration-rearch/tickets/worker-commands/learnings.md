# Learnings

## Expected

From `desc.yml`, `requirements.md` (parent decisions 14 to 16), `expect.yml` and `expect-test.yml` (no `testPlan.md`):

- `start` / `stop` / `restart` keep the `supervisor` ticket's mechanics. Here they lose every per-daemon option. `start` is refused in shared mode (`sharedModeNoWorker`, new `assertDedicatedWorkerRequired`), says "already running (pid N)", and keeps only `--maxParallelRun` and `--verbose`.
- New `readWorkerStatus` util, shared by the new `worker-status` command (`--json`; says "the worker should run but does not" first) and `dashboard`. It reads `state.json`, the process locks, `status/orchestrator.json` and both queues.
- New `worker-log` (`--process`, `--execution`, follow by default, `--noFollow`, `--lines`, `--json`) on top of a line filter in `completeLogTail`.
- `transcript` keyed by LumpExecution (`--execution`, default the latest of `--lumpName`, `--list`, a message when `writeTranscripts: false` left none). `lumpTranscriptFilePath` looks transcripts up by id.
- New `cancel <id>` / `--lumpName` / `--force` (decision 16).
- The dashboard renders the worker-status shape.
- Removed: `daemon-status`, `daemon-log`, `supervisor-log`, `supervise`, `formatDeamonLumpScopeCliOutput`, `assertDedicatedDaemonRequired`, `spawnDetachedLumpcodeWithPidFile`, `claimPidAndWriteMeta`, `testing/withAliveDaemon`, `STOP_ALL_DRAIN_TIMEOUT_MS`, and their tests.
- E2E: `daemonHelpers` becomes `workerHelpers`. `daemon-scenarios` and `git-driven-daemon-configs` become `worker-lifecycle`, `worker-network`, `worker-pool` and `worker-concurrency`, covering the parent acceptance criteria. `multi-base-branches` and `workflow-scenarios` run worker rounds.

## Landed

Working tree, no marker commit yet. About 92 files, +3175 / -4177.

- **CLI commands:**
  - `commands/start/main.ts`: removed options fail naming their replacement and are hidden from `--help`. Uses `assertDedicatedWorkerRequired`. Says "already running (pid N)" and names `worker-status` / `worker-log`.
  - `commands/stop/main.ts`, `commands/restart/main.ts`: `--daemonId`, `--lumpName`, `--all` removed.
  - New `commands/worker-status/`, `commands/worker-log/`, `commands/cancel/`.
  - Rewritten `commands/transcript/main.ts`.
  - `commands/dashboard/main.ts`: reads `readWorkerStatus`; code `sharedModeNoWorker`; `SHARED_MODE_DASHBOARD_MESSAGE` kept, built from the new util.
  - `commands/setup/main.ts`: the note names `worker-status` and `worker-log`.
  - `commands/index.ts`, `main.ts`: wiring. `worker-status` skips the stderr "should run" warning because its first line already says so.
- **Removed:**
  - Commands `daemon-status`, `daemon-log`, `supervisor-log`, `supervise`.
  - Utils `assertDedicatedDaemonRequired`, `formatDeamonLumpScopeCliOutput`, `spawnDetachedLumpcodeWithPidFile`, `claimPidAndWriteMeta`.
  - `testing/withAliveDaemon.ts` and the testing helpers only it used: `aliveDaemonSpawn`, `waitForDaemonPidFile`, `writeDaemonMetaSticky`, `daemonForegroundChild.*`.
  - `STOP_ALL_DRAIN_TIMEOUT_MS`. `commands/start/testing/` merged into `commands/start/unit.test.ts`.
- **CLI utils:**
  - New `readWorkerStatus/` (`WorkerStatus`) and `assertDedicatedWorkerRequired/`.
  - `completeLogTail` and `tailFile`: optional line filter. In follow mode, the filtered tail is printed from one read, then `tail -c +<bytes+1> -f` is piped through the filter.
  - `lumpTranscriptFilePath`: lookup by LumpExecution id; the tick-stamp variant is gone.
  - `processStartId`: `readProcessStartedAt` (an executor's start time for `worker-status`).
  - `addCommand`: options described `Removed: …` are hidden from help but still parsed; optional positional arguments are registered (`cancel [id]`).
  - `orchestratorTick`: see Gap.
- **Dashboard:** `types.ts` (`DashboardStatus` = the worker-status shape) and `page.ts` (processes, capacity, groups, watched branches, slots, both queues; daemon, supervisor and in-flight renderers gone), with their tests.
- **Tests:**
  - Unit: `start`, `stop`, `restart`, `worker-status`, `worker-log`, `transcript`, `cancel`, `dashboard`, `readWorkerStatus`, `assertDedicatedWorkerRequired`, `completeLogTail`, `lumpTranscriptFilePath`, `addCommand`, `orchestratorTick`, setup notes, dashboard page and server.
  - New `testing/workerQueueFixtures.ts`.
- **E2E:**
  - `harness/workerHelpers.ts` (replaces `daemonHelpers.ts`); `createE2eProject` (`groups`, `maxDiscoveryWorktrees` / `envFiles` in `localJson`), `gitHelpers` (`forcePushBranch`, `deleteRemoteBranch`, `listLocalBranches`), `e2eScope` (`stopWorkerOnTeardown`). `expectDaemonRunning` removed.
  - New `worker-lifecycle` (L1–L7), `worker-network` (N1–N2), `worker-pool` (P1–P4), `worker-concurrency` (C1–C2). `daemon-scenarios.test.ts` deleted.
  - `multi-base-branches`: worker rounds; S2 now asserts ranking by priority, then `discoveryBranches` order. `workflow-scenarios` and `worker-warning` updated.
- **Validation:** `npm run check-types` is clean.
  - CLI unit: 201 files, 1498 tests passing.
  - Dashboard: 22 tests passing.
  - `npm run test:e2e:ci`: 16 files, 69 tests passing. The new worker suites take about 20 minutes.
  - No command's `--help` mentions a daemon.

## Gap

- **Not in the expectation:**
  - `orchestratorTick/main.ts` (+1 case in its integration test): a watched branch deleted on the remote is now included in the tick's ref refresh, so its tracking ref is deleted and the supervisor's `pruneLocalBranches` sees `[gone]`. Before, the tick refreshed only branches still on the remote; WORKER-P4 ("a discovery branch deleted on the remote loses its local branch") failed without this fix.
  - Also not listed: `addCommand` (hidden removed options, optional arguments), `tailFile` (the filter lives there), `processStartId`, `testing/workerQueueFixtures.ts`, and the deleted daemon-only testing helpers.
- **Listed but absent:**
  - `commands/stop/stopAllProjectDaemons.ts` and `e2e/git-driven-daemon-configs.test.ts` were already gone (earlier tickets).
  - `commands/start/testing/general.unit.test.ts` was folded into the new `commands/start/unit.test.ts` (the launch cases kept) instead of trimmed in place.
- **Line counts:** `start`, `stop` and `restart` were much smaller than the estimates (-220 / -90 / -150), because the supervisor ticket had already rewritten them. `cancel` (+174) and `transcript` (+187 / -142, the `--list` from the execution queue) are above their estimates; the rest is close.
- **E2E coverage:** scenarios not repeated here because earlier tickets cover them, without a worker:
  - `discovery-pool-scenarios` (POOL-S2): `lump-plan`, `lump-status` and `context-status` while slot 0 holds another branch.
  - `run-scenarios` (RUN-S10): two concurrent runs of the same lump.

  Also omitted: the "execution worktrees present: same contexts from slot 0 and another slot" case, and P2's "project.json still read at origin/<primary>" check.

## Adjustments

- **Removed `start` options:** they stay in the schema, hidden from `--help`, and fail naming the replacement (`commit a group`, `start then worker-log`). They are not rejected by Commander as unknown, so the unit test can check the message. `migration-and-docs` still centralizes this in `removedCliNameMessage`. `stop` / `restart` per-daemon options are simply gone.
- **E2E group cron:** the E2E group uses a seconds cron (`* * * * * *`, accepted by croner), so a group fires at the orchestrator's next tick (~30 s per round) instead of the next minute.
- **Gated lump:** slow-lump scenarios use a workflow that waits on a file gate in the isolated `HOME` (`gatedWorkflowSource`). Its shell call is a tracked agent process whose pid the test reads.
- **Simulated `npm i -g`** (L6): a copy of `bin/` + `dist/` with the bundle's version string patched; `restart` runs from that copy.

## Review

### Problems found and fixed

- **`cancel` lost a race with the dispatcher** (implementation error).
  - Cause: `commands/cancel/main.ts` lists the queues first, then cancels each target. When an executor claimed a listed queued LumpExecution in between, `cancelQueued` returned false and the command only said "run `lumpcode cancel` again". So `cancel --lumpName` could exit successfully while that LumpExecution kept running, against decision 16 ("every queued or running LumpExecution of the lump").
  - Fix: after a failed `cancelQueued`, the command looks up the id in `running/` and handles it as running. A LumpExecution gets SIGTERM (and `--force` applies); a due item the planner claimed is refused, as a running one is. It reports "gone" only when the id is in neither folder.
  - Test: `cancel/unit.test.ts`, "a queued LumpExecution an executor claims while cancel runs is cancelled as a running one". A mocked `cancelQueued` claims the file first. The test fails on the old code (outcome `gone`, no SIGTERM).
- **The tick's gone-branch refresh missed a deletion it never saw** (implementation error, in the `orchestratorTick` fix this ticket added).
  - Cause: `gone` came from the in-memory `branchReads`. A watched branch deleted while no orchestrator ran (after a `stop`, a `restart` or a crash) was never in the new process's reads. A branch whose gone-refresh failed was dropped from the reads and never retried. In both cases the tracking ref stayed, the local branch never showed `[gone]`, and the supervisor never pruned it (WORKER-P4 holds only when the orchestrator lives through the deletion).
  - Fix: `gone` now comes from the local `refs/remotes/origin/*` refs that match a `primaryBranches` entry and are missing from the last successful `ls-remote`. A failed refresh is retried at the next tick. With no successful `ls-remote`, nothing is refreshed.
  - Test: `orchestratorTick/integration.test.ts`, "a watched branch deleted while no orchestrator ran still loses its tracking ref at the next one's first tick". It fails on the old code.
- **Tests that only asserted removed tokens were absent** (implementation error against `code-conventions/testing.md`).
  - Removed: `not.toMatch(/daemon/i)` in the `start`, `worker-status`, `assertDedicatedWorkerRequired`, CLI `dashboard` and dashboard `page` tests, and `not.toMatch(/daemon-status|daemon-log/)` in setup.
  - Also removed: the `start` case "lists only --maxParallelRun, --verbose and --json in its help". It checked that removed flags are absent; the `addCommand` test already covers hiding `Removed:` options. The positive assertions next to them stay.
- **Wording:** the `project-setup --mode` description said "on a daemon machine"; it now says "on a worker machine". Commander does not print option descriptions, so `--help` was already clean. The JSON schemas do carry the description.

Validation after the fixes:
- `npm run check-types`: clean.
- CLI unit: 201 files, 1499 tests passing.
- Dashboard: 22 tests passing.
- E2E with a rebuilt bundle: `worker-pool` (P1 to P4) and `worker-lifecycle` (L1 to L7), 11 tests passing. The other E2E files were not rerun.

### Left as is (noted, not fixed)

- **`worker-log` across a log rotation** (spec silent). Both follow modes use `tail -f` (by descriptor). Once the supervisor's `logRetention` renames `worker.log` to `worker.log.1`, a running `worker-log` keeps reading `.1`. Long-lived processes keep writing there through inherited descriptors, but new executors write to the new `worker.log`. `--noFollow` reads only `worker.log`. `tail -F` would lose the other half, so neither mode is complete. This needs a decision on how the supervisor ticket rotates, not a one-line change here. Rotation happens only once the first line is older than the retention period.
- **`cancel --force` and an orphan's agent processes** (spec choice kept). A SIGKILLed executor's agent process groups live until the next orphan recovery: a supervisor pass, the dispatcher, `run`, or `start` when the worker is stopped. Decision 16 says "[10] applies", and decision 6a does not list `cancel` among the callers of `killExecutionLeftovers`.

### Checked and sound

- Guarantees vs other processes, kill -9 and signals:
  - `cancelQueued` is one rename `queued/` → `done/`, so a claim and a cancel cannot both win.
  - SIGTERM and SIGKILL re-check the start id (`signalWorkerLockHolder`), so a reused pid is never signalled.
  - `worker-status` and `readWorkerStatus` only read: no lock taken, nothing launched. Two lock holders seen at the same moment show the first one.
- Rules broken elsewhere: no launch from an observation command. `startWorker` is called only from `start`, `restart` and `setup`. No command imports another command's `main`: the dashboard now uses the `readWorkerStatus` util. Nothing new writes a tracked file or pushes.
- Removed names: no source, schema or test reference to `daemon-status`, `daemon-log`, `supervisor-log`, `supervise`, `withAliveDaemon`, `claimPidAndWriteMeta`, `spawnDetachedLumpcodeWithPidFile`, `formatDeamonLumpScopeCliOutput`, `assertDedicatedDaemonRequired` or `STOP_ALL_DRAIN_TIMEOUT_MS`. They remain in `DOCS/` and in the memory notes, which `migration-and-docs` rewrites.
- No command's `--help` (root and every subcommand, from the bundle) mentions a daemon.
- Decision 14 states: running, draining, stopped and "should run but does not" map one to one from the supervisor lock and `desired`. "Should run" is the first line of `worker-status`. `worker-status` skips the stderr warning; the other observation commands keep it.
- Capacity counts only live-owner LumpExecutions that have a `dueItemId`, matching the dispatcher's running count. `run` LumpExecutions are listed apart.
- The queue position shown matches the dispatcher's FIFO (`createdAt`, then id).
- `worker-log --process` uses the exact prefixes the code writes (`supervisor`, `orchestrator:*`, `executor <id>`). The filtered follow reads once, then runs `tail -c +<bytes+1>`, so no line is printed twice or lost. Lines are appended whole.
- `transcript`: ids are fixed-length (`le-` plus 16 characters), so prefix matching cannot hide an exact id. The executor writes transcripts under the main worktree, the same root the command reads. With `writeTranscripts: false` the command says that none was written.
- `start`: removed options fail naming their replacement before the shared-mode gate. The 'already running (pid N)' message matches the spec. It does not check the main worktree; a unit test covers this.
- Spec choices that match the other decisions:
  - Removed `start` options are hidden but still parsed, so they fail with the replacement (decision 17).
  - `stop` / `restart` per-daemon options are simply gone.
  - A running due item is refused, also under `--lumpName` (decision 16).
- Tests attack behavior: real fixture processes for SIGTERM and SIGKILL, real queues on disk, real git for the tick, kill -9 E2E scenarios (L2, L3) and the network cut (N1).
