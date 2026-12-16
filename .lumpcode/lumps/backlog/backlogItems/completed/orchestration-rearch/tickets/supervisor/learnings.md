# Learnings

## Expected

Sources: `desc.yml`, `requirements.md`, `expect.yml` and `expect-test.yml`, with parent decisions 1a, 6a, 10, 14 and 17 and `types.md`. There is no `testPlan.md`.

- **`state.json` (`WorkerState`):** written only by `start`, `stop` and `restart`, and by `setup` through `startWorker`. `restart` keeps the stored `maxParallelRun` and `verbose`.
- **`startWorker`, the only launch path:**
  - checks git ≥ 2.33;
  - refuses while a 0.11 process is alive and removes dead 0.11 files;
  - writes `state.json` and launches the `supervisor` internal entry detached;
  - waits for a supervisor lock holder, launches one more if none appears, and fails naming `worker.log` if still none.
- **No implicit relaunch:** every command that resolves a project, other than the lifecycle commands, prints a one-line warning on stderr. `--foreground` fails, naming `start` and `worker.log`.
- **The supervisor process:**
  - git check, process lock, exits without `state.json`;
  - stops an orchestrator an earlier supervisor left;
  - recovers both queues' orphans;
  - keeps the orchestrator alive with a 5 s → 5 min backoff that resets after 10 min up;
  - on SIGTERM or SIGHUP, stops its orchestrator and leaves `desired` alone;
  - computes the pool size at each launch.
- **Cleanup pass, in order:** dead runs' agents, stale execution worktrees, dead owners' mirror refs, discovery slots, local branches, dead lock files, then retention.
- **The drain, `stop`, `restart`, and the ref refresh retry.**
- **Orchestrator:** reads `state.json` at its start. The dispatcher re-reads `desired` on each loop.
- **Removals:** `ensureProjectSupervisor`, `runSuperviseLocalPass`, `daemonLiveMeta`, `installDaemonProcessGuards`, the interim `stopOrchestrator`, and `start --foreground`. `supervise` stays as a stub.
- **Tests:** every test in `expect-test.yml`, written against real temp repos with `testing/workerProcessFixture.cjs` standing in for the bundle. `npm run test:e2e:ci` must pass.

## Landed

The change is in the working tree; the marker commit does not exist yet. All paths are under `packages/apps/cli/src/`.

- **New utils** (each with a barrel `index.ts`):
  - `workerState`, which also exports `resolveWorkerCapacity`;
  - `assertMinimumGitVersion`, which also exports `checkGitVersionOutput`;
  - `legacyDaemonProcesses`, which also exports `legacyProcessLabel`;
  - `startWorker`, `workerNotRunningWarning` and `runWorkerSupervisor`;
  - `cleanupWorkerLeftovers`, `removeStaleExecutionWorktrees`, `cleanDiscoverySlots` and `pruneLocalBranches`.
- **Changed utils:**
  - `workerPaths`: `workerStatePath`.
  - `workerLocks`: `listLiveWorkerLockHolders`, `listLiveWorkerProcessLockHolders`, `signalWorkerLockHolder`, `stopWorkerProcesses` and `removeDeadWorkerLockFiles`. `readLiveWorkerLockPid` is deleted.
  - `launchOrchestrator`: returns `{ pid, exited }`, a child that is not detached. The foreground path and `stopOrchestrator` are gone.
  - `internalEntry`: the `supervisor` entry. The orchestrator entry gains SIGHUP and loses its `maxParallelRun` input.
  - `runOrchestrator`: reads `state.json` and loses its `maxParallelRun` input.
  - `orchestratorDispatcher`: checks `desired` on each pass.
  - `orchestratorPlanner`: exports `recoverDueOrphans` and `settleDueItem`, and checks slots with `listLiveWorkerLockHolders`.
  - `refreshRemoteTrackingRefs`: lists the remote again and retries once on "couldn't find remote ref".
  - `retainLumpcodeLogs`: a `worker` option that also trims `worker.log` and both queues' `done/`.
  - `consts.ts` and `utils/index.ts`.
- **Commands:**
  - `start`, `stop`, `restart` and `setup` (`startWorker`, plus new `globalConfigFolderPath` / `entryScript` injections);
  - `supervise`, now a stub that fails naming `lumpcode start`;
  - `main.ts`: a `preAction` hook prints the warning, and `parse` becomes `parseAsync`.
- **Deleted:** the utils `daemonLiveMeta`, `ensureProjectSupervisor`, `installDaemonProcessGuards` and `runSuperviseLocalPass`, each with its tests, and `commands/stop/stopAllProjectDaemons.ts`.
- **Tests:**
  - New: `testing/workerProcessFixture.cjs` plus a `.ts` helper, and `e2e/worker-warning.test.ts`.
  - Every unit and integration test listed in `expect-test.yml`.
  - Rewritten: the `start`, `restart`, `stop`, `setup` and `supervise` tests.
  - E2E harness: `runForegroundUntilMarkers` became `runWorkerUntilMarkers`, a detached `start`, then `stop --force`, then a wait for the lock holders to go.
- **Results:**
  - `npm run check-types` passes.
  - CLI unit and integration: 206 files and 1516 tests pass. The `setup` "walks shared TypeScript…" test, which earlier tickets recorded as failing on base, passed here.
  - `daemon-scenarios` (5) and `worker-warning` (1) pass against the rebuilt bundle.
  - The full `npm run test:e2e:ci` (bundle rebuilt) passes: 13 files, 58 tests.

## Gap

- **Line counts over the estimates:**

  | File | Landed | Estimate | Why |
  | --- | --- | --- | --- |
  | `runWorkerSupervisor/main.ts` | +273 | +190 | The wake loop (watch, timers, signal), launch and crash handling |
  | `workerLocks/main.ts` | −12/+99 | −15/+30 | `stopWorkerProcesses` (SIGTERM, bounded wait, SIGKILL) and `removeDeadWorkerLockFiles`, shared by the supervisor, `stop` and `restart` |
  | `stop/unit.test.ts` | −959/+163 | −10/+70 | The old file tested per-daemon refusals (mid-run "busy", corrupt meta) that the new `stop` no longer has |
  | `supervise/main.ts` | −157/+8 | −210/+10 | |
  | `start/main.ts` | −181/+47 | −50/+25 | |

- **Files outside `expect.yml` / `expect-test.yml`:**
  - `utils/retainLumpcodeLogs/main.ts`: the `worker` option for `worker.log` and `done/` retention.
  - `testing/workerProcessFixture.ts`: spawns the fixture and waits for its lock, plus `workerSnapshot` and `killWorkerFixtures`.
  - `start/testing/testHelpers.ts`.
  - `e2e/multi-base-branches.test.ts` and `e2e/workflow-scenarios.test.ts`: only the helper rename.
- **Constants:** `ORCHESTRATOR_RESTART_BACKOFF_MS` is two constants: `ORCHESTRATOR_RESTART_BACKOFF_MS` (5 s) and `ORCHESTRATOR_RESTART_BACKOFF_MAX_MS` (5 min).
- **Drain message:** `worker-status` does not exist before `worker-commands`, so the message says "Draining: N executor(s) running, the worker … stops when they end; follow it in <worker.log>". `worker-commands` should switch it to `worker-status`.
- **`stop` when no supervisor is alive:** executors still running do not cause a drain. `stop` stops a live orchestrator, writes `stopped`, and leaves the executors to finish detached.
- **Dead 0.11 files are only removed.** `killDaemonLeftovers` is not called on them.
- **Live 0.11 processes** get SIGTERM with the 0.11 wait (`stopSupervisor`), then SIGKILL if they are still alive.
- **Docs:** `DOCS/` still mention `--foreground`, `supervise` and the per-daemon supervisor. Changing them is left to `migration-and-docs`.

## Adjustments

- **`setup` launched into the real `~/.lumpcode`.** It read `globalConfigFolderPath` from a module constant, so a test that accepted "Leave a worker running?" would have written there. `setup` now takes `globalConfigFolderPath` and `entryScript` injections, and its tests use a temp folder.
- **`restart` gained `--maxParallelRun`.** The spec says restart keeps the stored value "unless given a new one", which needs an option to give one.
- **`start --superviseOnly`** joins the ignored per-daemon flags (warned) and takes the normal path.
- **Slot detach test:** a slot is detached when its branch's `%(upstream:track)` is `[gone]`, not merely when the tracking ref is missing. So a local-only branch in slot 0 is never detached.
- **`cleanDiscoverySlots` skips a folder that is not a worktree.** `git symbolic-ref` inside it would resolve to the main repo's HEAD.
- **`workerState` atomic write test:** it checks behavior: a concurrent reader never sees a partial file, and no temp file is left. `vi.spyOn` cannot spy on `node:fs/promises` exports under ESM.
- **Test pitfall** (caught twice): `vi.waitFor(() => expect(await holder()).toBe(launches[0]?.pid))` passes at once while both sides are `undefined`. Assert that the launch exists first.
