# Learnings

## Expected

Sources: `desc.yml`, `requirements.md`, `expect.yml`, `expect-test.yml`, and parent decisions 3 to 5a, 9 and 11 to 13. There is no `testPlan.md`.

- **Groups:** `.lumpcode/groups/<id>.{json,yml,yaml}` with a `GroupConfig` and a `groupConfig.schema.json`. The tick reads them with `git show <sha>:path` and keeps a file only on the branch its `discoveryBranch` names. The same id on two branches is an error.
- **Tick** (every 30 s, no user code, no worktree, no slot move): `ls-remote`, a ref refresh of the changed watched branches, groups by `git show`, lump names by `ls-tree`. A due group writes its weighted cycle as due items (`cron-<group>-<firedAt>-<position>`), then `lastFiredAt`. A group whose due items are still queued or running is coalesced.
- **Planner:** due-queue orphans are recovered first. A batch is the first *n* due items, where *n* = `maxParallelRun` minus the worker's LumpExecutions queued or running. Branch discovery runs in child processes, at most one per slot, each awaited 60 s (4b). Then, under the context reservation lock only, it recovers execution orphans, excludes reserved contexts, builds the planning queues and runs the fill. The fill ends each item planned, `nothingToDo` or `cancelled`.
- **Dispatcher:** detached executors, FIFO, while the worker's running LumpExecutions are below `maxParallelRun`. A `run` LumpExecution does not count; an executor started but not yet claimed does.
- **`OrchestratorStatus`** has a single writer. **Process:** `runOrchestrator` under the orchestrator process lock, `launchOrchestrator`, and the `orchestrator` internal entry.
- **Cutover:** `start`, `restart` and `setup` launch the orchestrator; `stop` also stops it.
- **Removals:** the daemon tick, daemon config files, dedicated scoring and preflight, and the dedicated paths of `runLumpFromLumpName` / `runLumpFromJsConfig`. Every test listed in `expect-test.yml`.

## Landed

The change is in the working tree; the marker commit does not exist yet. All paths are under `packages/apps/cli/` unless noted.

- **Types and schema:** `src/types/{DueItem,GroupConfig,index}.ts`, `cli-types/src/types.ts` and `src/schemas/groupConfig.schema.json`.
- **New utils:**
  - `groupConfig`, `readGroupConfigs`, `groupCronState` and `orchestratorStatus`.
  - `orchestratorTick`: also has `openDueQueue`, `createTickState`, `listLumpNamesAt` and `groupCoveredLumps`.
  - `orchestratorPlanner/{main,weightedCycle}.ts`: also has `createPlannerState` and `BranchDiscoveryRunner`.
  - `orchestratorDispatcher`, `runOrchestrator`, and `launchOrchestrator` (also `stopOrchestrator` and `readLiveOrchestratorPid`).
- **Changed utils:** `workerPaths` (`groupCronStatePath`, `orchestratorStatusPath`), `internalEntry` (the `orchestrator` entry), `workerLocks` (new `readLiveWorkerLockPid`), `consts.ts`, `utils/index.ts`.
- **Commands:** `start`, `restart`, `stop`, `setup`, `supervise`, `daemon-status` and `run`. The `run` change is one line: the `effectiveDiscoveryBranch` input is gone.
- **Shared mode only:** `readDaemonMeta`, `startDaemonDesired`, `assertDedicatedDaemonRequired` (comment), `runLumpFromLumpName`, and `runLumpFromJsConfig/{main,withWorkspaceLockHooks}.ts`.
- **Deleted:** every util in the `expect.yml` "removed" sections, with its tests. Also the five `start/testing` daemon suites, `testing/daemonConfigFileJson.ts` and `e2e/git-driven-daemon-configs.test.ts`.
- **Tests:**
  - Every new file in `expect-test.yml` exists, plus the new fixture `src/testing/orchestratorProject.ts`.
  - Updated: the command tests, the `runLumpFrom*` tests, `internalEntry/unit.test.ts`, `testing/withAliveDaemon.ts` (now `spawnLegacyDaemon`), `testing/index.ts`, `e2e/harness/daemonHelpers.ts`, `e2e/multi-base-branches.test.ts` and `e2e/daemon-scenarios.test.ts`.
- **Results:**
  - `npm run check-types` passes.
  - CLI unit and integration: 1478 of 1479 pass. The one failure is the known `setup` "walks shared TypeScript…" test, which also fails on the base commit.
  - E2E run against the rebuilt bundle: `daemon-scenarios` (4), `multi-base-branches` (8) and `workflow-scenarios` (2) all pass.
  - A temporary E2E smoke test ran the real chain: cron fire, due item, branch discovery child, LumpExecution, detached executor, push. It passed and was then deleted.

## Gap

- **Line counts over the estimates:**

  | File | Landed | Estimate | Why |
  | --- | --- | --- | --- |
  | `orchestratorPlanner/main.ts` | +487 | +260 | Late-child scheduling (4b), slot status, the no-line cache, the loop |
  | `orchestratorTick/main.ts` | +263 | +170 | |
  | `orchestratorDispatcher/main.ts` | +178 | +130 | |
  | `runOrchestrator/main.ts` | +159 | +110 | |
  | `launchOrchestrator/main.ts` | +125 | +60 | Carries `stopOrchestrator` |
  | `restart/main.ts` | −132/+53 | −40/+15 | |
  | `start/testing/general.unit.test.ts` | −457/+101 | −250/+60 | |
  | `runLumpFromJsConfig/unit.test.ts` | −372/+5 | −30/+10 | |

- **Files outside `expect.yml`:** `commands/run/main.ts`, `utils/workerLocks/main.ts`, `testing/withAliveDaemon.ts`, `testing/orchestratorProject.ts`, `start/testing/superviseOnly.unit.test.ts` (dropped a case that started a real daemon), `commands/stop/unit.test.ts`, `internalEntry/unit.test.ts`, and three E2E files plus their harness. The E2E files are listed under Adjustments.
- **Not in Vitest:**
  - Branch discovery runs in process: the planner takes an injectable `BranchDiscoveryRunner` and the tests pass `discoverBranch` on the real pool. The reason is that Vitest has no CLI bundle to re-run (the same limit independent-run recorded).
  - Executors are faked through an injectable `ExecutorStarter`.
  - "kill -9 mid-batch" is simulated with the state a killed orchestrator leaves behind: a dead lock file, due items claimed by a dead owner, and one LumpExecution written before its due item completed.
- **Slot status:** `lastMoveError` lands on the slot whose `lumpcode-refreshed` marker names the failed branch. A failed move that never wrote a marker is only logged. The branch discovery result does not carry a slot index.
- **Branch cap in shared mode:** `evaluateTooManyOpenBranchesSkip` returns early in shared mode, so `runLumpFromJsConfig`, now shared-only, never applies the cap. The helper is kept.
- **Supervisor interim:** `start` no longer calls `ensureProjectSupervisor`. A still-running legacy supervisor that finds a `desired.json` respawns `start --foreground --daemonId …`, which now starts the orchestrator in the foreground. The supervisor ticket replaces this.

## Adjustments

- **Planner details the spec leaves open:**
  - Lumps that give a branch no line (disabled, or not one of their discovery branches) are cached by branch, sha, lump and local config fingerprint. That branch is not read again for those lumps until it moves.
  - A branch that cannot start a child within the 60 s delay of its batch (because the cap is held by late children) is "not ready" too.
  - A late child read only the lumps its batch asked for. A later batch that reuses it skips the lumps it did not read, and logs it.
- **`start` options during the interim:** `start` keeps `--include`, `--exclude`, `--daemonId`, `--cronSetup` and `--lumpName` declared, ignores them and warns that groups replace them. `worker-commands` removes them.
- **`restart` and `stop`:** `restart` is `stopOrchestrator` (30 s) followed by a detached `launchOrchestrator`. `stop` stops the orchestrator on every path.
- **E2E needed for the build and test suite to pass at the end of the ticket:**
  - `runForegroundUntilMarkers` now commits an every-minute group (`pushE2eGroup`) before `start --foreground`.
  - `DAEMON-MDB-S4` commits `releaseLine` on `ver/0.0.9`, because the worker reads lumps committed on origin only.
  - `daemon-scenarios` lost `DAEMON-S2` (detached daemon pid and meta) and the `stop --all` daemon drain case, because both test the removed detached daemon. `DAEMON-S4` keeps its behavior check (the disabled lump does not run) without the daemon log line.
  - `worker-commands` still owns the worker E2E scenarios and the removal of `daemon-scenarios`.
- **A test race, not a product bug:** a full-suite run showed context `a3` twice in the `runOrchestrator` restart test. The cause was the test's snapshot. It read `queued/`, then `running/`, while fake executors claimed files in between, so one LumpExecution appeared in both reads. The snapshot is now keyed by LumpExecution id. The dispatcher reads `queued/` before `running/` for the same reason: a claim between the two reads counts twice, never zero times.
- **Timing test made robust:** the 4b test's second batch now uses a longer wait on the same planner state, so whether the late child is reused no longer depends on load.
