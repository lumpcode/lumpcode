# Requirements: Orchestration re-architecture (umbrella, parked)

| Field | Value |
| --- | --- |
| **Backlog** | `orchestration-rearch` · parked in `keep/` · umbrella |
| **Order** | 0.12.0 (`remove-steps`, `lean-api`) → `lump-sessions` → **`orchestration-rearch`** → `followup` |
| **Decided** | 2026-12-12, grilled |
| **Packages** | `@lumpcode/cli` (supervisor, orchestrator, dispatcher, webhook server, LumpRun coordinator, `start` / `stop` / `run` / `daemon-status`), `@lumpcode/core` (discovery split from execution), docs (worker pages) |
| **Supersedes** | `keep/daemon-orchestration` (per-lump priority and weight in a daemon), deleted 2026-12-12 (git history) |
| **Related** | `keep/webhook-trigger` (the webhook trigger and `ContextsInput.trigger`) |
| **Diagram** | `architecture.excalidraw` in this folder |

The lump API (`contexts`, `workflow`, `followup`) does not change. The process structure, the scheduling and the workspace handling do.

## Problem statement and motivation

Today one daemon process per `daemonId` runs croner, discovers its lines on the main checkout under an exclusive lock, and runs them. Consequences:

- One long-lived process per daemon keeps the first build of every imported package (`daemon-stale-lumpcode-packages`).
- Discovery is serialized on the main checkout even when every line reads the same commit, and switching it between discovery branches reruns `refreshCommand` every time.
- Concurrency, weights between lumps, catch-up of missed fires and manual `run` versus daemon coordination are each solved in a different place (`maxParallelRun` per daemon, `missedFire`, `waitTimedOut` retries, lock `fail` versus `wait`).
- A webhook trigger has no place to plug in.

## Goals

1. Three sources produce the same unit of work, a **LumpRun**: a cron group, a webhook, `lumpcode run`.
2. One file queue per project, one capacity (`maxParallelRun`), weights between lumps of a group.
3. Discovery as close as possible to execution, so a run works on the freshest git state.
4. A crash of any process loses no work and leaves no lock held.
5. Two runs of the same lump, on the same or different discovery branches, never take the same context.

## Non-goals

- Changing the lump API. `contexts` keeps its name and always returns a list of contexts; it gets `trigger` later (`keep/webhook-trigger`).
- The webhook server's details (decision 7 is open).
- Native Windows. Linux and macOS are supported; WSL 2 is supported as Linux (systemd enabled in `/etc/wsl.conf`, the VM kept alive, the repo on the Linux filesystem, the agent installed in WSL). A native Windows adaptation comes later (Task Scheduler, Job Objects, `keep/windows-step-job-object`).
- Coordinating several projects on one machine. Lumpcode stops at the project.
- Coordinating several workers on one repo (reservations are worker-local, as locks are today).
- `followup`: it comes after this umbrella and builds on it (workspace hand-over, host relaunch by the supervisor).

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Group** | Replaces "daemon". A config, not a process: a trigger (cron or webhook), include/exclude, per-lump weights, optional `maxParallelRun` cap. `.lumpcode/groups/<id>.ts`, or created by `lumpcode start --group …`. |
| **LumpRun** | `{ lumpName, discoveryBranches, trigger: { kind: 'cron' \| 'webhook' \| 'run', payload? }, contextNames?, lumpVariables?, groupId? }`. One file in the queue. |
| **Line** | One lump on one discovery branch. A LumpRun carries every line of its lump. |
| **Main worktree** | The project checkout. Common git dir and worker-local ignored files (`local.json`, `.env`). It never changes branch. |
| **Discovery worktree** | `.lumpcode/discovery/<branch>/`, one per discovery branch, detached at the latest sha of that branch and refreshed. Scans and discoveries of that branch read it. |
| **Execution worktree** | `.lumpcode/worktrees/<branch>/`, one per run that has work. Its lock reason is the reservation. |

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **Daemons become groups, not processes.** Long-lived processes per project: supervisor, orchestrator, webhook server, dispatcher. Short-lived: one coordinator per LumpRun and its children. `desired.json` / `DaemonMeta` per daemon, the per-daemon keep-alive and croner per daemon go away. |
| 1a | **Supervisor** is a tiny loop: no user code, no git. It keeps the orchestrator, the webhook server, the dispatcher (and later followup hosts) alive and cleans leftovers of dead processes. It is itself kept alive by **systemd** (`Restart=always`) on Linux and **launchd** on macOS, and relaunched by any `lumpcode` command that finds it dead. |
| 1b | **Orchestrator** produces LumpRuns from cron groups; it keeps no state it cannot rebuild (queue on disk, running runs found by pid, `lastFiredAt` on disk). |
| 1c | **The supervisor checks the git version** at start and refuses to start orchestration below the minimum (`git worktree lock --reason`, see 5c). |
| 2 | **Scan only what changed.** Every 30 s tick: one `git ls-remote --heads origin` (no lock). Scan cache per branch keyed by the **scanned** sha and the hash of the local config. A branch whose sha changed is rescanned: its discovery worktree **moves** (see 5a), then the configs are loaded in a child process. Branches scan in parallel. The tick waits for its scans; each scan only waits on its own branch, and only after a new commit there. The supervisor judges the orchestrator by its pid (any heartbeat timeout must exceed the refresh timeout). The scan lists lumps (`discoveryBranch`, `disabled`) and groups. A scan result depends only on the commit and the local config. |
| 3 | **Cron due-ness without a scheduler.** One record per group under `~/.lumpcode/` with `lastFiredAt`. A group is due when the cron's next occurrence after `lastFiredAt` (croner `nextRun`, paused) is past. Missed occurrences fire once. A new group starts at `lastFiredAt = now`. Precision ≤ 30 s. Optional `timezone` on the group. |
| 4a | **One queue per project**: `~/.lumpcode/queue/<project>/{queued,running}/`, one JSON file per LumpRun. Enqueue = write a temp file and rename into `queued/`; claim = rename `queued/x` → `running/x` (only one process wins). `maxParallelRun` is the project capacity (project `local.json`); a group may cap its own share. |
| 4b | **The dispatcher** is its own process (no user code, no git): it watches `queued/` (`fs.watch` plus a periodic re-read) and the end of runs, and starts the next LumpRun as soon as a slot frees. Order: LumpRuns from `lumpcode run` first, then FIFO. |
| 4c | **Weights are applied by the orchestrator, not the dispatcher.** A weight is a share of runs started, not of machine time. Each fire produces a round of R LumpRuns (R = group cap, else project capacity) ordered by smooth weighted round robin; the remaining credit per lump is kept in the group record. The orchestrator tops up: per (group, lump) it pushes the target count minus the LumpRuns already queued (dedup is the quota-1 case). |
| 4d | **One LumpRun per lump, with every line.** The orchestrator puts all discovery branches of the lump in `discoveryBranches`; ranking lines happens inside the run (5). A lump runs as several LumpRuns in parallel when its quota says so; reservations keep them apart. |
| 5 | **One discovery worktree per discovery branch, then an execution worktree per run.** The main worktree no longer switches branch. A discovery worktree is created on demand (`git worktree add --detach` under the git lock, then a first full refresh) when the scan sees a branch carrying lumps, and removed when the branch is gone from the remote or after N days without a commit or a run. No cap for now; disk use grows with glob discovery branches (`<prefix>/*`). |
| 5a | **One lock per discovery worktree, with two modes.** Shared: read the checkout (load configs, `contexts`, statuses); any number of holders at the same sha. Exclusive: **move** the discovery worktree to a new sha; waits for readers, and new readers wait behind a waiting writer. A move is: `git fetch origin <branch>`, `reset --hard` to the fetched sha (under the git lock too), copy `worktreeFiles` (5f), then the merged `refreshCommand` (`project.json` / `local.json`, for example `npm install`, codegen) with the git lock released, since it may run for minutes. The refresh gets `LUMPCODE_PROJECT_ROOT` (the main worktree) in its environment. Readers only ever see a refreshed tree. A failed refresh skips that branch, as today. The refresh runs once per new commit of its branch, never because another branch was read. The orchestrator scan and the coordinator use the same move. Distinct from the existing **git common-dir lock** (exclusive, short, around every mutation of the shared `.git`: fetch, worktree add/lock/remove, commit, push, reset). Order: discovery-worktree lock, then git lock. |
| 5b | **LumpRun flow** (coordinator process, no user code): for each discovery branch (in parallel, each on its own discovery worktree), bring that worktree to the latest sha (exclusive only if it must move), hold it shared, fork a child that loads the config, calls `contexts`, computes statuses, reports, then the coordinator releases the shared lock. Then: **exclude** contexts reserved by other worktrees, **rank** lines by their best `toDo` context, **reserve** under the git lock (re-read, take free contexts of the best line up to `numberOfContextsPerBranch`, fall back to the next line), **execute** in the winning child, stop the others. Nothing free: the run ends as nothing to do. |
| 5c | **The execution worktree is the reservation.** `git worktree add -b lump/<lump>/<suffix>` then `git worktree lock --reason '{"pid":…,"contexts":[…]}'` (two commands under the git lock; `add --reason` is too recent for some distributions). Read back with `git worktree list --porcelain` or `.git/worktrees/<id>/locked`. Comparison key: lump + context name, never the discovery branch. A worktree whose pid is dead and whose branch is not on the remote is stale and removable. Without `followup` the worktree is unlocked and removed after the push. |
| 5d | **One child per branch, single path.** Node caches modules by path, so a config is loaded once per process. The winning child executes with its config already loaded at the chosen sha. A shortcut for single-line lumps (no child) is a later optimization. Worker threads were rejected for execution (no `process.chdir`, weaker isolation). |
| 5e | **`projectRoot` stays in `WorkflowInput`, documented, and means the main worktree.** In a workflow, read only worker-local files ignored by git there (`.env`, secrets); read repo files in `workspacePath`. The config is loaded from a discovery worktree, so `projectRootFromConfigUrl(import.meta.url)` returns that worktree: right for `contexts` (tracked files of its branch, shared lock held), wrong for a workflow (the worktree may move to a newer sha during execution). Dynamic imports in a workflow resolve at call time and are not guaranteed. A read-only `workerFiles` API may deprecate `projectRoot` later. |
| 5f | **`worktreeFiles`**: globs relative to the main worktree in `project.json`, overridable in `local.json` (for example `[".env", ".env.*", "**/.env", ".npmrc"]`, default empty). Lumpcode copies the matching files from the main worktree into **every worktree it creates**: a discovery worktree on each move (after the reset, before the refresh), an execution worktree at creation (before the workflow). Only files ignored by git in that branch are copied; a tracked file is never overwritten (warning). Copies, not symlinks: a tool writing its local `.env` never changes the worker's. The template's `copyEnvFiles` goes away; project preparation (`npm ci`) stays in the workflow with `once` (`lean-api` decision 10). |
| 6 | **`lumpcode run` on a worker.** When orchestration runs on the project, `run` enqueues a LumpRun (`trigger.kind: 'run'`, ahead of others) and follows it (live transcript, exit code; Ctrl-C stops following; `--detach`; a way to cancel). Otherwise it runs the same flow in the CLI process (shared mode unchanged). Options: `--context` (repeatable; a reserved context gives skipped), `--discoveryBranch` (one line), `--lumpVariables '<json>'` (override with the `lean-api` spread rule). The lock `fail` / `wait` split disappears. |
| 7 | **Webhook server: a producer of LumpRuns**, kept alive by the supervisor. Details later (`keep/webhook-trigger`). |

## Process map

| Process | Lifetime | User code | Git | Role |
| --- | --- | --- | --- | --- |
| Supervisor | Long, kept by systemd / launchd | No | No | Keep the others alive, clean leftovers, check git version |
| Orchestrator | Long | Only in scan children | Yes (scan) | `ls-remote`, scan cache, due groups, weighted rounds, enqueue |
| Webhook server | Long | No | No | Receive POST, enqueue |
| Dispatcher | Long | No | No | Watch queue, start coordinators within capacity |
| Coordinator | One LumpRun | No | Yes | Locks, exclusion, ranking, reservation, children |
| Child | One branch of one LumpRun | Yes | Through Lumpcode | Load config, `contexts`, statuses; the winner executes |

## Open questions

1. Webhook server: where it runs, authentication, payload shape, how it lines up with `run --context` (`keep/webhook-trigger`).
2. `refreshCommand` cost: it runs once per new commit of a discovery branch. Option: skip it when a key the operator names (for example the hash of `package-lock.json`) is unchanged since the last refresh. Also: a refresh that updates submodules writes the shared `.git` (`.git/modules`) outside the git lock; decide whether such a refresh takes the git lock.
3. Exact group file shape (`.lumpcode/groups/<id>.ts`), and how `start` / `stop` / `restart` / `daemon-status` map to groups, supervisor and queue.
4. Followup on top of this: execution worktree hand-over (rewrite the lock reason with the host pid), host relaunch by the supervisor, removing idle followup worktrees and recreating them on the next event (same path, so sessions resume).
5. Template worktree: clone a prepared worktree's dependencies copy-on-write (APFS, btrfs, XFS) to cut preparation time, for execution worktrees and for new discovery worktrees.
8. Discovery worktree eviction: the value of N, and whether a cap on their number or disk use is needed for glob discovery branches.
6. Minimum git version to require.
7. Followup hosts and capacity: they do not count today; revisit in `followup`.

## Follow-ups outside this umbrella

- Document the `projectRoot` rule (5e) with `lean-api` docs.
- With 5f: remove `copyEnvFiles` from `.lumpcode/templates/main.ts` and from the scaffolded template, and set `worktreeFiles` in this repo's `project.json`.
