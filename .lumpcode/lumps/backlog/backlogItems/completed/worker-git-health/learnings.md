# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`) and `requirements.md` ask for a worker `health` status model (`WorkerHealthStatus` with `git` and an empty `agents: []`) in `status/orchestrator.json`, `WorkerStatus` and `DashboardStatus`. Git is checked two ways: the tick's existing `ls-remote` is the read check, and `probeGitWriteAccess` (a `git push --dry-run origin :refs/heads/__lumpcode_access_probe__`) is the write check. The write probe runs at startup, then every 5 min, again when read recovers, and early after an executor `failed` or a `fetch`-stage slot move failure. A `'pushed'` execution refreshes write ok. `worker.log` gets a line under `orchestrator:health` only when something changes. Failures add `status.notes`, and `worker-status` and the dashboard get a `Health` section/card after `Processes`. All of this is report-only. No `testPlan.md` or `expect.yml` exists.

## Landed

testImpl stage (commit `27e4b2a8`, `LUMP: backlog - worker-git-health_testImpl`): skipped tests, plus the types and throwing stubs they compile against.

- New `packages/apps/cli/src/utils/workerHealth/` (`main.ts`, `index.ts`). It holds stubs that throw `not implemented`: `probeGitWriteAccess`, `deriveGitHealthStatus` and `createWorkerHealthTracker`. It also has the real types and constants: `GitWriteProbe`, `WorkerHealthTracker` (`get`, `recordTick({ lsRemote, now })`, `recordPushed(at)`, `requestWriteProbe()`), `GIT_WRITE_PROBE_INTERVAL_MS` and `GIT_WRITE_PROBE_TIMEOUT_MS`. Exported from `utils/index.ts`.
- `utils/orchestratorStatus/main.ts`: the health types, `health?` on `OrchestratorStatus`, and `setHealth` on the handle (a stub that rejects).
- Optional inputs that are typed but not yet wired: `TickInput.health`, `RunOrchestratorInput.probeGitWrite` / `gitWriteProbeIntervalMs`, `runDispatcherLoop({ onExecutionDone })`, and `onFetchFailure` on `PlannerContext` / `BranchDiscoveryContext`. Also `WorkerStatus.health?` and `DashboardStatus.health?` (`packages/apps/dashboard/src/types.ts`).
- Skipped tests:
  - `workerHealth/unit.test.ts`: the `deriveGitHealthStatus` matrix. Tracker tests cover startup, the 5-minute cadence, a read error keeping `lastOkAt` and skipping the write probe, recovery re-probes, write errors, `requestWriteProbe`, `recordPushed` resetting the timer, transition-only logging, and publishing through `status.setHealth`.
  - `workerHealth/integration.test.ts`: a real bare repo. Covered: ok without the probe ref, ok with the probe ref (exit 0), refs unchanged in both, unreachable origin, a `receivepack` that refuses (read-only key), and a timeout.
  - `orchestratorStatus/unit.test.ts`: `setHealth`.
  - `readWorkerStatus/unit.test.ts`: `health` forwarding, and note order (should-run note, then git, then failing agents).
  - `commands/worker-status/unit.test.ts`: `Health` section placement, and not checked / unknown / failing / agent lines.
  - `dashboard/src/page.unit.test.ts`: `Health` card after `Processes` for absent / ok / unknown / error (escaped, `last ok`, top note) / agents.
  - `runOrchestrator/integration.test.ts`: startup health logged once under `orchestrator:health`; a failing write probe stays report-only; `'pushed'` refreshes `lastOkAt` with no extra probe; `'failed'` makes the next tick probe again.
  - `orchestratorPlanner/integration.test.ts`: `onFetchFailure` called for stage `fetch` only.
- `e2e/worker-lifecycle.test.ts`: a one-line `// impl (worker-git-health): ...` assertion left as a comment in WORKER-L1 instead of a new E2E block.

impl stage (working tree, no marker commit yet): every test skipped by testImpl is unskipped, and the WORKER-L1 E2E `health.git` assertion is enabled. No test body changed.

- `utils/workerHealth/main.ts`: `probeGitWriteAccess` runs `git push --dry-run origin :refs/heads/__lumpcode_access_probe__` through `runGitCommand` (60 s default timeout, `signal`). Exit 0, or stderr matching `remote ref does not exist|unable to delete`, is ok. Any other failure returns the trimmed `runGitCommand` message. Also `deriveGitHealthStatus` and `createWorkerHealthTracker`. The tracker probes write when it has never checked write, when the interval has passed, when read recovers, or after `requestWriteProbe`. It never probes after a failed `ls-remote`. It warns on a new error per check, logs `git: ok (read + write)` when the derived status turns `ok`, and publishes through `status.setHealth`.
- `orchestratorStatus/main.ts`: real `setHealth`.
- `orchestratorTick/main.ts`: `refreshWatchedBranches` returns the `ls-remote` result. The tick calls `health.recordTick` at its end, after groups are fired and status is published, without awaiting it (see Review). A tracker error is only warned.
- `runOrchestrator/main.ts`: builds the tracker with the `orchestrator:health` logger. Passes it to the tick, `onFetchFailure` to the planner (`requestWriteProbe`), and `onExecutionDone` to the dispatcher (`'pushed'` calls `recordPushed(pushedAt ?? now)`, `'failed'` calls `requestWriteProbe`).
- `orchestratorDispatcher/main.ts`: after a claimed executor exits, it reads `done/<id>.json` via `queue.list('done')` and calls `onExecutionDone`.
- `orchestratorPlanner/branchDiscovery.ts`: `collect` calls `onFetchFailure` when a move fails at `stage: 'fetch'`.
- `readWorkerStatus/main.ts`: forwards `health` and adds health notes right after the should-run note. There is one git note: the read failure wins over the write failure. Then one note per failing agent.
- `commands/worker-status/main.ts`: `Health` section after `Processes`, and the command description mentions it. `commands/worker-log/main.ts`: the `--process` description lists `orchestrator:health`.
- `dashboard/src/page.ts`: `renderHealth` card after `Processes`.
- Docs: `DOCS/start/observe.md` has a new canonical `### Git health` section, and the log tag list adds `orchestrator:health`. `DOCS/reference/commands.md` links to it from `worker-status`, `worker-log` and `dashboard`.
- Checks: `npm run build`, `check-types`, `lint`, cli unit+integration (2053 tests), dashboard (27), and `test:e2e:ci` (77 passed; `repo-self-worker` was already skipped) all pass.

## Gap

- E2E: requirements ask for a check that `worker-status --json` includes `health.git`. That assertion is left commented in WORKER-L1 for `impl` to enable. A live assertion would fail during testImpl, and a separate block would duplicate L1. *(impl: enabled, passes.)*
- Requirements list a separate unit test of the probe's output parsing. This stage tests every probe outcome against a real bare repo in `workerHealth/integration.test.ts` and does not repeat them as a unit matrix.
- impl: requirements name `DOCS/operate/worker.md`, which does not exist. The Git health docs went into `DOCS/start/observe.md#git-health`, the page that already covers `worker-status` and the log.
- impl: `worker-log`'s `--process` description (`commands/worker-log/main.ts`) is not in the requirements. It was updated so the new log tag is listed.
- impl: a failed executor or fetch only marks the write probe due for the next tick (≤ 30 s). There is no separate immediate trigger; the requirements allow either.

## Adjustments

- Decided contract: tracker timestamps (`checkedAt`, `lastOkAt`, write cadence) come from the tick's `now`, and `recordPushed(at)` restarts the 5-minute timer from `at`. Text formats the tests pin down: `  git: not checked yet`, `  git: unknown (read ok <t>, write not checked)`, and a failing line starting `  git: error (read ok <t>, write error <t>)` with the error and `last ok <t>`.
- The probe tests were checked once against a throwaway implementation, then reverted. That implementation treated `remote ref does not exist|unable to delete` in stderr as ok, and all 5 tests passed on git 2.43.
- impl: the health probe runs at the end of the tick, not right after `ls-remote`, so planning is not held up by a 60 s probe. Each warning names the check (`git read check failed:` / `git write check failed:`), while the `ok` info line follows the derived git status. A `unknown` status gets no log line, because after the first tick it only shows up when the write probe never ran.

## Review

Problems found and fixed:

- **A slow write probe held up scheduling** (implementation error). `runOrchestratorTick` awaited `health.recordTick`, which awaits the write probe (up to 60 s). `runOrchestrator` waits for `tick()` before `planner.wake()`, and it awaits the first tick before the planner even starts. So a hung push held planning and dispatch, which breaks the spec's report-only rule. Fix: `orchestratorTick/main.ts` no longer awaits `recordTick`. Test: `runOrchestrator/integration.test.ts` "a write probe that hangs does not hold planning nor dispatch" (times out without the fix).
- **A push recorded during a probe was overwritten** (implementation error). `recordTick` read `write` before awaiting the probe, then wrote the probe result over it. A `recordPushed` (fired by the dispatcher) that landed mid-probe was lost, and `lastWriteCheckAt` moved back in time. Fix: the tracker runs `recordTick` and `recordPushed` one at a time (an internal promise chain). That also keeps ticks from overlapping now that the tick no longer awaits. Test: `workerHealth/unit.test.ts` "a push recorded while a write probe runs is not overwritten by the probe result".
- **A probe request during a probe was lost** (implementation error). `writeProbeRequested` was cleared after the probe, so an executor `failed` or fetch failure that arrived mid-probe got no early re-probe. Fix: clear the flag (and set `lastWriteCheckAt`) before the probe starts. Test: "requestWriteProbe while a write probe runs still makes the next tick probe".
- **Read recovery not logged while write still failed** (ambiguous spec). The spec asks for a line whenever a check's status changes, and `DOCS/start/observe.md` says the log notes a recovery. But only the overall `git: ok (read + write)` was logged. Read going error → ok while write kept the same error produced no line. Fix: `INFO git <read|write> check ok` when a check recovers but overall git is still `error`. Test: "read recovering while write still fails logs the read recovery once".

Checked and sound:

- Crash / kill -9: the tracker is in memory only. A restart probes again on the first tick, and `orchestrator.json` keeps the last health for a stopped worker. Writes go through `createOrchestratorStatus`'s serialized temp-file-and-rename.
- Signal: the probe gets the stop `signal` through `runGitCommand`. An aborted probe skips the update, so nothing is published once the lock is released.
- Single writer: only `runOrchestrator` builds the tracker, and `setHealth` is the only health writer. Executors and discovery children only produce `done/<id>.json` and move outcomes, which the orchestrator reads.
- Zero mutation: `probeGitWriteAccess` is `--dry-run` of a delete. The integration tests check the remote refs are unchanged, both with and without the probe ref.
- An executor killed with no `done/<id>.json` triggers no early probe. The spec only asks for `failed` and `pushed`, and the 5-minute probe still covers it.
- Notes order (should-run, git, agents), the `Health` placement after `Processes` in both UIs, and HTML escaping on the dashboard are each tested.
- Tests: no constant-mirroring or duplicate tests found. The `deriveGitHealthStatus` matrix tests the module's own function, and the probe outcomes are tested once, against a real bare repo.
- No helper or option can be removed: `probeGitWrite` / `gitWriteProbeIntervalMs` are the injection points the spec asks for, and `onExecutionDone` / `onFetchFailure` are the two callbacks it names.
- Checks after the review: `lint`, `check-types`, cli tests (2057), `build`, `test:e2e:ci` (77 passed, 1 skipped) all pass.

