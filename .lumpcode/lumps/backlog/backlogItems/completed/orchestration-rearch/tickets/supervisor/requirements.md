# Requirements: Supervisor

| Field | Value |
| --- | --- |
| **Backlog** | `supervisor` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `orchestrator` |
| **Packages** | `@lumpcode/cli` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Today each daemon has its own supervisor and meta files. The worker needs one tiny process per project that keeps the orchestrator alive and cleans what dead processes leave, and one way to start, stop and restart it.

## Goals

Implement parent decisions [1a](../../requirements.md#d1a), [6a](../../requirements.md#d6a), [10](../../requirements.md#d10) (supervisor side), the mechanics of [14](../../requirements.md#d14) and the legacy processes of [17](../../requirements.md#d17):

1. **`state.json`** (`WorkerState`): written only by `start`, `stop`, `restart` (and `setup` through `startWorker`). `start --maxParallelRun N` stores N; `start` without it stores none, so `local.json` applies; `restart` keeps the stored `maxParallelRun` and `verbose` unless given new ones.
2. **One launch path, `startWorker`**, used by `start`, `restart` and `setup` ("Leave a worker running?"):
   - checks git against `MINIMUM_GIT_VERSION` (2.33) and fails with the installed version and the minimum;
   - refuses while a 0.11 daemon or supervisor is alive, naming `lumpcode stop`; removes dead 0.11 files. The 0.11 files: daemons under `<globalConfigFolderPath>/daemons/<project>.*` (`resolveDaemonPaths`), the supervisor's `<globalConfigFolderPath>/supervisor/<project>.pid`, `.meta.json` and `.log` (`supervisorPaths`);
   - writes `state.json` (`desired: running`) and launches the supervisor detached (internal entry input `{ projectRoot, globalConfigFolderPath }`, output appended to `worker.log`);
   - a live supervisor lock holder: "already running", nothing launched (the rewrite of `desired` cancels a drain);
   - after launching, waits up to `WORKER_START_LOCK_WAIT_MS` (10 s) for a supervisor lock holder and launches one more when none appears (two that started together may both exit, [1a](../../requirements.md#d1a)); none after that second launch: a Failure naming `worker.log`;
   - reports `started` with the supervisor pid only once that lock is held.
3. **No implicit relaunch**: no other command launches the worker. When `desired` is `running` and no supervisor holds its lock, every command that resolves a project prints a one-line warning on stderr (so `--json` output stays parseable), except `start`, `restart`, `stop`, `setup` and the internal entries; commands without a project (`login`, `logout`, `reset-presets`, `project-setup`, help) print nothing. `worker-status` gets its own line in `worker-commands`.
   - `--foreground` goes: the option stays parsed only to fail with "`--foreground` was removed: run `lumpcode start` and read `<worker.log path>`" (`migration-and-docs` later moves it to `removedCliNameMessage` with `worker-log`).
4. **The supervisor process** (`supervisor` internal entry, no user code, no network):
   - checks git again; takes its process lock (a second copy exits); no `state.json` or `desired: stopped`: exits at once;
   - once it holds its lock, SIGTERMs a live orchestrator left by an earlier supervisor and waits for it (30 s, then SIGKILL); never touches executors;
   - keeps the orchestrator alive: `launchOrchestrator` returns the child; an exit while `desired` is `running` is a crash, relaunched after a backoff of 5 s doubling up to 5 min, back to 5 s once an orchestrator stayed up 10 min;
   - SIGTERM or SIGHUP to the supervisor: it stops its orchestrator (30 s, then SIGKILL), then exits, without writing `desired`;
   - recovers the due queue's and the execution queue's orphans at its start, before launching the orchestrator (the planner's `recoverDueOrphans` and `settleDueItem` get exported for it);
   - computes the pool size the way the orchestrator does at its start (`state.json` `maxParallelRun`, else `local.json`; `maxDiscoveryWorktrees` over both) each time it launches one, and its cleanup uses that value, so it never removes a slot the running orchestrator may use.
5. **The orchestrator reads `state.json` at its start** (`maxParallelRun`, `verbose`; else `local.json`) and uses that value for the planner, the dispatcher and the discovery pool. The dispatcher re-reads only `desired` on each loop: `stopped` starts no new executor; a missing `state.json` reads as `running`.
6. **Cleanup on each pass, in order**, each step logging and going on after a failure:
   1. `killExecutionLeftovers` for every execution `running/` file whose owner is dead (worker or `run` executors);
   2. stale execution worktrees, found only through `git worktree list --porcelain` (`listExecutionWorktrees`, which unquotes the lock reason): stale = locked with a dead owner, or unlocked; a lock reason that does not parse is kept; removed with `removeExecutionWorktree`, listed without the lock, then removed with `removeExecutionWorktree` (`expectedLumpExecutionId` for a dead owner, `onlyIfUnowned` for an unlocked one), whose own git-lock section re-reads and removes (never wrapped in a second `withGitCommonDirLock`: it is not reentrant); there is no followup record yet (always absent until `followup`);
   3. dead owners' mirror refs;
   4. discovery slots, each under its slot lock taken without waiting (a held lock: skipped until the next pass), then the git lock for the git commands: a slot whose branch is gone on the remote is detached; a slot at an index ≥ the pool size (`maxDiscoveryWorktrees` was reduced) is removed, worktree and folder; slot 0, the main worktree, is never removed;
   5. local branch pruning ([6a](../../requirements.md#d6a)): delete every local branch checked out in no worktree that is `lump/*` or whose upstream is gone; never a branch without upstream or checked out somewhere;
   6. dead holders' files under `locks/`; `logRetention` trimming of `worker.log`, transcripts, history and both queues' `done/` (parent [6a](../../requirements.md#d6a)).
7. **Drain**: the supervisor watches `execution/running/` (fs.watch plus each pass, as the dispatcher does), so it sees the last executor end within seconds. Once `desired` is `stopped` and no worker executor is alive, the supervisor re-reads `desired` one last time while holding its lock; still `stopped`: it stops the orchestrator and exits; `running` again (a `start` during the drain): it goes on.
8. **`stop`**: writes `desired: stopped`.
   - Executors still running: returns at once with "draining: N executors running, the worker stops when they end; `worker-status` to follow".
   - None: SIGTERMs the supervisor (which stops its orchestrator and leaves `desired`), waits for both to exit (30 s, then SIGKILL) and says stopped.
   - No supervisor lock holder but a live orchestrator: SIGTERMs it, same wait.
   - Nothing running or no `state.json`: "the worker is not running", exit 0 (the E2E teardown's `stop --json --force --all` accepts it).
   - Also stops live 0.11 daemons and supervisor (SIGTERM, the 0.11 wait) and removes their files.
   - `--force`: SIGTERMs the worker's executors (parent [14](../../requirements.md#d14)), SIGKILL after `EXECUTOR_FORCE_STOP_WAIT_MS` (30 s), then goes on as with none running.
   - `--daemonId`, `--lumpName` and `--all` are accepted and ignored until `worker-commands` removes them; `stopAllProjectDaemons` and `stopOneDaemon` give way to the above.
9. **`restart`**: SIGTERM the supervisor and wait for it (it stops its orchestrator), SIGTERM an orchestrator still alive, then `startWorker` with the stored `maxParallelRun` unless given a new one. Running executors go on.
10. **A ref refresh that races a deleted branch**: when the fetch fails because a branch listed by `ls-remote` no longer exists, `refreshRemoteTrackingRefs` lists the remote again and retries once, so an executor at its first step does not end `failed`.

## Non-goals

- systemd or launchd units (follow-up). Followup hosts (later).
- `worker-status`, `worker-log`, the dashboard and the removal of old commands and options with their replacement named: `worker-commands`.

## What it removes

`ensureProjectSupervisor`, `runSuperviseLocalPass`, `daemonLiveMeta`, `installDaemonProcessGuards`, the interim `stopOrchestrator` of `launchOrchestrator`, `start --foreground` and the in-process foreground path of `launchOrchestrator`, and their tests.

It keeps, until `worker-commands` removes their last caller: the `supervise` command, `spawnDetachedLumpcodeWithPidFile` and `claimPidAndWriteMeta` (used by `testing/withAliveDaemon.ts`, the fixture of the `stop` and `daemon-status` tests), `supervisorPaths`, `readDaemonMeta`, `readDaemonPidIfAlive`, `stopDaemon`, `resolveDaemonPaths`, `killDaemonLeftovers`. `migration-and-docs` deletes those still left. The build and the test suite pass at the end of every ticket.

## Testing strategy

The unit suite has no CLI bundle, and `spawnInternalEntry` defaults to `process.argv[1]` (vitest under test). So:

- `startWorker`, `runWorkerSupervisor`, `stop`, `restart` and `setup` take injections: `entryScript` (the script `spawnInternalEntry` runs), the pass interval, the backoff, the waits, and on `runWorkerSupervisor` an orchestrator launcher;
- `testing/workerProcessFixture.cjs` (new) stands in for a supervisor or an orchestrator: it takes the named worker process lock (`<pid>.<startId>.<token>.lock`) and stays alive, exits at once, or ignores SIGTERM, per its arguments; a 0.11 fixture is the same process with the 0.11 pid and meta files written for it (the `supervise` command no longer runs);
- `runWorkerSupervisor` runs in-process in its integration test, with the fixture as orchestrator;
- the real chain (bundle, `start`, supervisor, orchestrator, executor, `stop`) runs in E2E through `cliBundlePath`.

Integration tests on real temporary repos (behavior, not calls):

- kill -9 of the orchestrator: it comes back within a pass; a crash-looping orchestrator comes back after growing delays, and the delay resets after a long run;
- `start` with no supervisor launches one and reports its pid once its lock is held; two `start`s at once leave at most one supervisor, and exactly one after a further `start`;
- a killed supervisor with `desired: running`: `lump-status` (E2E, through the bundle) launches nothing and warns on stderr, and `lump-status --json` stays parseable;
- `start --maxParallelRun 3`: the planner, the dispatcher and the discovery pool use 3; after `restart` still 3; after `stop` then `start` without the option, `local.json`'s value;
- `stop` with a running executor returns at once and the worker exits once the executor ends; `start` during that drain keeps the worker; `stop` with none returns once everything exited; `stop` with a live orchestrator and no supervisor stops it;
- `restart`: the old supervisor exits before the new one starts, the old orchestrator is not relaunched by the old supervisor, a running executor's `running/` file is untouched;
- a live 0.11 supervisor (a fixture process with its pid files): `start` refuses and names `stop`; `stop` stops it and removes its files; `start` then works;
- a git below 2.33 (stubbed `git --version`): `start` fails with both versions and launches nothing;
- SIGTERM to the supervisor stops its orchestrator;
- cleanup: a dead executor's agent group is killed before its worktree is removed; a worktree whose lock names a live LumpExecution is never touched; a lock reason that does not parse is kept; a `lump/*` branch left by a killed executor is deleted; a discovery branch deleted on the remote is detached from its slot and loses its local branch; slots beyond a reduced `maxDiscoveryWorktrees` are removed; a branch without upstream, or checked out in a slot or an execution worktree, is kept; dead lock files and old `done/` files are deleted;
- a branch deleted between `ls-remote` and the fetch: the refresh succeeds after one retry.

The E2E scenarios run the worker detached (`start`, then `stop`), as `DAEMON-S6` does; `npm run test:e2e:ci` passes.

## Acceptance criteria

- At most one supervisor and one orchestrator per project at any time (rarely zero for one pass).
- Only `start`, `restart` and an accepted `setup` launch the worker.
- No worktree is removed while a dead run's agent still runs in it.
- Local branches and discovery slots never pile up, and pruning never deletes a branch with no upstream or one checked out in a worktree.
- `stop` never hangs on a long-lived process, and `restart` never leaves the old orchestrator running.
