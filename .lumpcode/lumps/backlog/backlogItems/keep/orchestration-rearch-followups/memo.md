# orchestration-rearch follow-ups

Found by the completion audit of `orchestration-rearch` (2026-12-17). Paths are relative to `packages/apps/cli/src/` unless marked `core/`. Each item says what does not match, then the smallest fix.

## Behavior

1. **Worker commands read `project.json` from disk** (decision 5 names them among the `git show` readers). `worker-status`, `worker-log`, `start`, `restart` and `dashboard` read the working copy (`commands/worker-status/main.ts`, `commands/start/main.ts`). Fix: read it at `origin/<primary>`, as the orchestrator, executor, `run` and discovery child do.
2. **The planner counts dead owners in its capacity** (`utils/orchestratorPlanner/main.ts`, the count of queued and running files with a `dueItemId`). Decision 9 counts live owners only: a dead executor shrinks one batch until recovery. Self-healing. Fix: reuse the dispatcher's live count.
3. **Core falls back to "every context `toDo`"** when the ref refresh fails (`core/src/helpers/getToDoContextList/main.ts`), and core's default refresh still runs an unlocked `git fetch --prune` when no `gitLock` is given (`core/src/helpers/refreshRemoteTrackingRefs/main.ts`). Reachable from `lump-plan` and shared mode, never from the worker. Fix: return a Failure, or warn that statuses are unknown; take the git lock or drop the unlocked default.
4. **`setup` on a repo that already has daemons** stops at "Already set up" and does not add the global group. Either reword the acceptance criterion to "the scaffold adds it" (d17 has no conversion command), or offer the group there.
5. **An executor that dies after its push but before completing its file** ends `orphaned`. Check the remote to report it `pushed`.
6. **`worker.log` copy-then-truncate rotation** loses a line written between the copy and the truncation, once per retention period. Acceptable; note it if it matters.
7. **A restart whose ref refresh fails** can delete a group's cron state from an old tracking ref and skip a missed occurrence (planner-followups learnings).

## Missing tests (the code exists)

- The network cut while a LumpExecution is queued (WORKER-N1 cuts the remote before `start`, so no executor runs): assert it ends `failed` and nothing stays in `running/`.
- The supervisor's own git version re-check.
- A lump in two groups is in both cycles.
- The worker config is read once and applied only after `restart`.
- The 15-minute discovery move timeout (only the abort path is tested).
- A worktree outside the pool holding the branch fails the move.
- A signal sent to the discovery child.
- An `envFiles` file not ignored in the target is not copied.
- Git refusing the `switch` ends the run `failed`.
- The warning for a weight on a lump outside the group.
- `run` aborted by SIGTERM or SIGHUP (only SIGINT is tested); `run` writes no `worker.log`.
- `--verbose` reaching the children.
- The 60 s `readyDelay` default (tests pass their own).

## Spec and docs

- d9 says the dispatcher does "no git": it should read "no git except orphan recovery (d10)", which takes the git lock.
- `DOCS/config/advanced.md` still says dedicated mode "locked-preflights the clone".
- Rename the test helpers `testing/daemonTestEnv.ts` and `createDaemonCommandTestProject`.
- AGENTS.md says a non-loopback dashboard without a password refuses to start; `commands/dashboard/unit.test.ts` tests that it warns and still serves. Reconcile (outside the rearch).
