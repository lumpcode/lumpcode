# Requirements: Orchestrator: tick, planner, dispatcher

| Field | Value |
| --- | --- |
| **Backlog** | `orchestrator` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `independent-run` |
| **Packages** | `@lumpcode/cli`; group schema in `src/schemas/` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Daemons become groups (committed JSON or YAML), and one orchestrator process per project replaces the per-daemon ticks: it fires crons into a due queue, plans due items just in time in batches the size of the free capacity, keeps the discovery worktree pool current on demand (the main worktree is its slot 0), and starts executors.

## Goals

1. **Groups** (parent [13](../../requirements.md#d13), `GroupConfig` in `types.md`): `.lumpcode/groups/<id>.{json,yml,yaml}`, read with `git show <sha>:path` at each watched branch's fetched sha, kept only when `discoveryBranch` equals that branch; same id on two branches is an error; `groupConfig.schema.json`.
2. **Tick** (decision [3](../../requirements.md#d3), every 30 s): `ls-remote`; refs changed: ref refresh ([5f](../../requirements.md#d5f)), then groups by `git show origin/<b>:…`, lump names by `ls-tree`; no worktree, no move; a due group writes its cycle as due items `cron-<group>-<firedAt>-<cyclePosition>` (one per lump × weight, from the group file and lump names only), then `lastFiredAt` (`groups/<id>.cron.json`); a group with due items still queued or running is coalesced (decision [3](../../requirements.md#d3)).
3. **Planner** (decisions [4](../../requirements.md#d4), [4a](../../requirements.md#d4a), [4b](../../requirements.md#d4b), [6](../../requirements.md#d6), [12](../../requirements.md#d12)): a batch = the first *n* due items (oldest `dueAt`, then group, then `cyclePosition`), *n* = `maxParallelRun` minus the worker's LumpExecutions queued or running, after recovering the due queue's orphans; candidate branches of each distinct lump by `ls-tree`; branch discovery in child processes, one per branch and at most one per slot, each taking its slot's lock, moving it if behind, then loading the batch's lumps there (lump configs cached per sha and local config hash); then under the context reservation lock only: orphan recovery of the execution queue (decision [10](../../requirements.md#d10), with `killExecutionLeftovers`), exclusion, a planning queue per lump (best free contexts across its lines, `numberOfContextsPerBranch`, `dependsOnContexts`, branch cap), then the fill: each due item in order takes the next entry of its lump's planning queue as a LumpExecution (`dueItemId`, `branchSuffix`), else ends `nothingToDo`; an item whose group is gone, `disabled` or no longer covers its lump ends `cancelled`; [4b](../../requirements.md#d4b) delays (a line not ready is skipped for the batch).
4. **Discovery pool** (decisions [5](../../requirements.md#d5), [5a](../../requirements.md#d5a)): `maxDiscoveryWorktrees` slots (default `maxParallelRun`), slot 0 the main worktree, the others `.lumpcode/discovery/<n>/`, used through `ensureDiscoveryWorktreeLatest` (from `independent-run`) by the branch discovery children only; on demand only; a late child ([4b](../../requirements.md#d4b)) finishes its move unattended.
5. **Dispatcher** (decision [9](../../requirements.md#d9), a loop of the orchestrator): starts detached executors while the worker's running LumpExecutions (with a `dueItemId` and a live owner) are below `maxParallelRun`; FIFO; orphan recovery of LumpExecutions.
6. **`OrchestratorStatus`**: one in-memory state, one writer, rewritten on every change.
7. Log prefixes `orchestrator:tick`, `orchestrator:planner` (branch discovery children included), `orchestrator:dispatcher`.

## Non-goals

- The supervisor and the commands (next tickets). Webhook triggers.

## What it removes

`daemonTickScheduler`, `daemonSchedulerFiles`, `startDaemonDesired`, `launchStartDaemon`, `validateDaemonLaunch`, `assertDaemonStartAllowed`, `listRunningProjectDaemons`, `resolveDaemonCommandScope`; daemon config utils (`daemonConfigFile`, `discoverDaemonConfigFiles`, `reconcileDaemonConfigFiles`, `daemonsDirPath`, `resolveDaemonId`, `daemonFileBaseName`); dedicated discovery (`discoverDedicatedLumpsForScanBranch`, `scoreDedicatedLumpLine`, `reorderDedicatedLumpLines`, `preflightDiscoveryBranchWithLock`, `runPreflight`, `runProjectPreflight`); their unit tests. Check each against `run` and shared mode first.

The dedicated paths of `runLumpFromLumpName` and `runLumpFromJsConfig` lose their last caller with `runForeground` (`run` and `setup` call them in shared mode only since `independent-run`): they keep the shared path, and `preflightDiscoveryBranchWithLock` and `runProjectPreflight` can then go.

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

Integration tests: a group on a non-primary branch is inert; duplicate ids error; a missed cron fires once; a crash between the due items and `lastFiredAt` does not fire twice; a cycle holds each lump the group covers as many times as its weight, interleaved, and a fire while the group still has due items is coalesced; a batch is the size of the free capacity, oldest `dueAt` first; the fill gives each item the next entry of its lump's planning queue (the same line twice when its contexts are better) and ends an item `nothingToDo` when its lump has no free context or hits the branch cap; more branches than slots reuses slots; a force-push is followed; `maxDiscoveryWorktrees: 1` runs with the main worktree alone, switching branches; `project.json` is read from `origin/<primary>` while slot 0 sits on another branch; `maxParallelRun` excludes `run` LumpExecutions; a slot, the main worktree included, has its branch checked out at the remote's latest sha, and a change left in it is gone after its next move; a line not ready after the [4b](../../requirements.md#d4b) delay is skipped and comes back at the next fire (the delay is injectable, so the test does not wait 60 s).

## Acceptance criteria

- The tick never runs user code and never moves a slot.
- Disk holds at most `maxDiscoveryWorktrees` discovery worktrees, the main worktree included.
- The same lump plans the same contexts from any slot.
- A slot always reads its branch at the remote's latest sha.
- A killed orchestrator loses no due item and runs no context twice after restart.
- The execution queue never holds more worker LumpExecutions than `maxParallelRun`.
