# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`) and `requirements.md` ask for a worker `health` status model (`WorkerHealthStatus` with `git` and an empty `agents: []`) in `status/orchestrator.json`, `WorkerStatus` and `DashboardStatus`. Git is checked two ways: the tick's existing `ls-remote` is the read check, and `probeGitWriteAccess` (a `git push --dry-run origin :refs/heads/__lumpcode_access_probe__`) is the write check. The write probe runs at startup, then every 5 min, again when read recovers, and early after an executor `failed` or a `fetch`-stage slot move failure. A `'pushed'` execution refreshes write ok. `worker.log` gets a line under `orchestrator:health` only when something changes. Failures add `status.notes`, and `worker-status` and the dashboard get a `Health` section/card after `Processes`. All of this is report-only. No `testPlan.md` or `expect.yml` exists.

## Landed

testImpl stage: skipped tests, plus the types and throwing stubs they compile against. There is no marker commit yet.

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

## Gap

- E2E: requirements ask for a check that `worker-status --json` includes `health.git`. That assertion is left commented in WORKER-L1 for `impl` to enable. A live assertion would fail during testImpl, and a separate block would duplicate L1.
- Requirements list a separate unit test of the probe's output parsing. This stage tests every probe outcome against a real bare repo in `workerHealth/integration.test.ts` and does not repeat them as a unit matrix.

## Adjustments

- Decided contract: tracker timestamps (`checkedAt`, `lastOkAt`, write cadence) come from the tick's `now`, and `recordPushed(at)` restarts the 5-minute timer from `at`. Text formats the tests pin down: `  git: not checked yet`, `  git: unknown (read ok <t>, write not checked)`, and a failing line starting `  git: error (read ok <t>, write error <t>)` with the error and `last ok <t>`.
- The probe tests were checked once against a throwaway implementation, then reverted. That implementation treated `remote ref does not exist|unable to delete` in stderr as ok, and all 5 tests passed on git 2.43.
