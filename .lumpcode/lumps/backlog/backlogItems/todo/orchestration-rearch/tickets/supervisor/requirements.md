# Requirements: Supervisor

| Field | Value |
| --- | --- |
| **Backlog** | `supervisor` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `orchestrator` |
| **Packages** | `@lumpcode/cli` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Today each daemon has its own supervisor and meta files. The worker needs one tiny process per project that keeps the orchestrator alive and cleans what dead processes leave.

## Goals

Implement parent decisions [1a](../../requirements.md#d1a), [6a](../../requirements.md#d6a) and [10](../../requirements.md#d10) (supervisor side):

1. `state.json` (`WorkerState`): written only by `start` / `stop` / `restart`; any command relaunches a dead supervisor only when `desired` is `running`.
2. Launched detached by `start` (`--foreground` for debugging); `git --version` at start, refusing below the minimum.
3. Keeps the orchestrator alive through the process lock; restarts a crash-looping orchestrator with a backoff; at start, stops long-lived processes left by an earlier supervisor (live but not its child) and waits for them to exit.
4. Cleanup on each pass, in order: `killExecutionLeftovers` for every execution `running/` file whose owner is dead (worker or `run` executors); then stale execution worktrees (found only through `git worktree list --porcelain`, lock reason unquoted; owner dead and no followup record, or unlocked), read and removed in one git-lock section; then dead owners' mirror refs; then local branch pruning (parent [6a](../../requirements.md#d6a)): delete every local branch checked out in no worktree that is `lump/*` or whose upstream is gone; never a branch without upstream or checked out somewhere.
5. Drain: stops the orchestrator once `desired` is `stopped` and no worker executor is alive.

## Non-goals

- systemd or launchd units (follow-up). Followup hosts (later).

## What it removes

`ensureProjectSupervisor`, `runSuperviseLocalPass`, `supervisorPaths`, `daemonLiveMeta`, `readDaemonMeta`, `readDaemonPidIfAlive`, `installDaemonProcessGuards`, `stopDaemon`, `resolveDaemonPaths`, the `supervise` internals, and their tests.

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

Integration tests: kill -9 the orchestrator, it comes back; two commands relaunching a dead supervisor at once leave one; a dead executor's agent group is killed before its worktree is removed; a worktree whose lock names a live LumpExecution is never touched; a `lump/*` branch left by a killed executor is deleted; a discovery branch deleted on the remote loses its local branch; a local branch without upstream, and a branch checked out in a slot or an execution worktree, are kept.

## Acceptance criteria

- At most one supervisor and one orchestrator per project at any time (rarely zero for one pass).
- No worktree is removed while a dead run's agent still runs in it.
- Local branches never pile up, and pruning never deletes a branch with no upstream or one checked out in a worktree.
