# Requirements: Orchestration re-architecture (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `orchestration-rearch` · priority **20** · umbrella |
| **Order** | `remove-steps` → `agent-command-module` → **`orchestration-rearch`** → `lean-api` → `lump-sessions` → `followup`. In 0.12.0, before `lean-api` (decided 2026-12-14): `lean-api` then lands on the worker code instead of the daemon code this umbrella removes, and users get one breaking release |
| **Decided** | 2026-12-12/13, grilled, then reviewed by an independent agent; launch, lifecycle, freshness and git minimum decided 2026-12-16 after the `orchestrator` review |
| **Packages** | `@lumpcode/cli` (supervisor, orchestrator with tick, planner and dispatcher, executor, `FileQueue`, `start` / `stop` / `restart` / `run` / `worker-status` / `worker-log` / `transcript` / `cancel`, the `global` group in the scaffold), `@lumpcode/core` (execution of an explicit context list), `cli-types` / `cli-utils` (`trigger` in `GetContextListFnInput` and the `ContextMatchFn` input, carried into `ContextsInput` by `lean-api`; group types), docs (worker pages) |
| **Supersedes** | `keep/daemon-orchestration` (per-lump priority and weight in a daemon), deleted 2026-12-12 (git history) |
| **Related** | `keep/webhook-trigger` (the webhook trigger: server, `webhook` due items, `trigger: 'webhook'` with a payload), `keep/run-parameters` (new `lumpcode run` options) |
| **Diagram** | `architecture.excalidraw` in this folder |
| **Types** | `types.md` in this folder (every interface, path and writer) |

The lump API does not change, except the `trigger` it receives. The process structure, the scheduling and the workspace handling do.

This umbrella lands before `lean-api`, on today's config. **`contexts`** below means the lump's context sourcing as one CLI call: today `getContextListFn`, `contextMatchFn`, the path-template map or `contextListJson`; the `contexts` function once `lean-api` lands. **`files()`** means the codebase file list (today `codeBasePaths`, computed before each call; lazy with `lean-api`). The executor runs today's `runLump` lifecycle in its execution worktree; `lean-api` later removes `setupFn`, `teardownFn`, `contextRunState` and `postSetupWorkspace*` there.

## Problem statement and motivation

Today one daemon process per `daemonId` runs croner, discovers its lines on the main checkout under an exclusive lock, and runs them. Consequences:

- One long-lived process per daemon keeps the first build of every imported package (`daemon-stale-lumpcode-packages`).
- Discovery is serialized on the main checkout even when every line reads the same commit, and switching it between discovery branches reruns `refreshCommand` every time.
- Concurrency, weights between lumps, catch-up of missed fires and manual `run` versus daemon coordination are each solved in a different place (`maxParallelRun` per daemon, `missedFire`, `waitTimedOut` retries, lock `fail` versus `wait`).
- A webhook trigger has no place to plug in.

## Goals

1. Triggers (cron and `lumpcode run`; later a webhook, `keep/webhook-trigger`) feed the same planner and executor: cron (later a webhook) writes due items, one per lump occurrence; `lumpcode run` plans one LumpExecution directly ([7](#d7)).
2. One process discovers, ranks and reserves; execution only executes what was reserved.
3. One capacity per project (`maxParallelRun`), weights between lumps of a group, no slot spent on a lump with nothing to do.
4. A crash of any process loses no due item and leaves no lock held.
5. Two runs never take the same context, whatever their discovery branch.

## Non-goals

- Changing the lump API (that is `lean-api`, after this umbrella). The context sourcing gains `trigger: 'cron' | 'run'` here (the inputs of `getContextListFn` and `contextMatchFn`; `lean-api` keeps it in `ContextsInput`); `'webhook'` and its payload come with `keep/webhook-trigger`.
- The webhook trigger (`keep/webhook-trigger`) and new `lumpcode run` options such as `--lumpVariables`, several contexts or `--group` (`keep/run-parameters`).
- Native Windows. Linux and macOS are supported; WSL 2 is supported as Linux (the VM kept alive, the repo on the Linux filesystem, the agent installed in WSL). A native Windows adaptation comes later (Task Scheduler, Job Objects, `keep/windows-step-job-object`).
- Coordinating several projects on one machine, or several workers on one repo (reservations are worker-local, as locks are today).
- `followup`: it comes after this umbrella and builds on it.

## Vocabulary

Terms are grouped by role; each names its type in [`types.md`](types.md) when it has one. In prose, "slot" always means a discovery worktree slot; identifiers, paths and status fields use the full name.

| Term | Meaning |
| --- | --- |
| **Worker** | One project's fixed set of processes on one machine: the supervisor, the orchestrator and the executors it starts (decision [14](#d14)). State in `~/.lumpcode/workers/<project>/` (`WorkerState`). |
| **Supervisor** | Long-lived, tiny: keeps the orchestrator alive and cleans leftovers of dead processes; no user code, no network (decisions [1b](#d1b), [6a](#d6a)). |
| **Orchestrator** | Long-lived: one process per project running three loops, the tick, the planner and the dispatcher (`OrchestratorStatus`). |
| **Tick** | The orchestrator's first loop, every 30 s: `ls-remote`, groups and lump names by `git show` and `ls-tree`, due crons to the due queue; no user code (decision [3](#d3)). |
| **Planner** | The orchestrator's second loop, and the planning code `lumpcode run` shares: turns due items into LumpExecutions; the only code that reserves contexts, under the context reservation lock (decision [4](#d4)). |
| **Dispatcher** | The orchestrator's third loop: starts one executor per queued LumpExecution while the worker's running ones are below `maxParallelRun` (decision [9](#d9)). |
| **Executor** | Short-lived: one process per LumpExecution, in its execution worktree; revalidates, runs the workflow, pushes (decision [5b](#d5b)). |
| **Trigger** | What asked for the work (`LumpTrigger`): `cron` (a group's cron) or `run` (`lumpcode run`); later `webhook`. Passed to `contexts`. |
| **Group** | Replaces "daemon". A config, not a process: lumps (include/exclude), per-lump weights, and its triggers (`cron`, later `webhook`). Committed as `.lumpcode/groups/<id>.{json,yml,yaml}` (`GroupConfig`, decision [13](#d13)); no group is created from the command line (decision [14](#d14)). |
| **Cycle** | What one group fire writes: one due item per lump × weight, interleaved (weights 3 and 1: a, a, b, a); a group fires again only once its cycle is consumed (decisions [3](#d3), [4a](#d4a)). |
| **Due item** | One lump's turn in a cycle (`DueItem`): "lump X of group G is due since `dueAt`". Not work yet: the planner turns it into one LumpExecution or ends it "nothing to do". `lumpcode run` writes none (decision [7](#d7)). |
| **Due queue** | `queues/due/`: the due items, served oldest `dueAt` first (`FileQueue<DueItem, DueItemResult>`). |
| **Batch** | The due items the planner takes at once: the first *n*, *n* = `maxParallelRun` minus the worker's LumpExecutions queued or running (decision [4](#d4)). |
| **Line** | One lump on one discovery branch, as branch discovery read it (`DiscoveredLine`). |
| **Planning queue** | Per lump of a batch, its next LumpExecutions in order, each one line and its best free contexts (`PlanningQueue`, decisions [4](#d4), [12](#d12)). In memory only. |
| **LumpExecution** | A resolved unit of execution: one lump, one discovery branch, the names of the contexts reserved for it (`LumpExecution`). One file in the execution queue. |
| **Execution queue** | `queues/execution/`: the LumpExecutions, FIFO; a file in `queued/` or `running/` reserves its contexts (`FileQueue<LumpExecution, LumpExecutionResult>`, decision [6](#d6)). |
| **Context reservation lock** | `locks/contextReservation/`: held only while a planner (the orchestrator's or a `lumpcode run`'s) reads which contexts are reserved and writes LumpExecutions, so two planners never reserve the same context (decision [6](#d6)). Never held during branch discovery. Every lock and the race it prevents: `types.md`, Locks. |
| **Orphan** | A `running/` file whose owner (`ProcessOwner`: pid and start id) is dead; recovered by decision [10](#d10). |
| **Watched branches** | `primaryBranches` from `project.json`, globs expanded against the last `ls-remote`: the branches the tick reads groups from and branch discovery may visit. |
| **Branch discovery** | A child process (of the planner or of `lumpcode run`) that takes a discovery worktree slot's lock, brings it to one branch's latest sha, then loads lumps there and returns their lines (`BranchDiscoveryInput`, `BranchDiscoveryResult`, decisions [4](#d4), [5a](#d5a)). |
| **Main worktree** | The project checkout. Common git dir and worker-local ignored files (`local.json`, `.env`, `.npmrc`). On a worker it is **slot 0 of the discovery worktree pool** ([5](#d5)): dedicated, moved between branches like any slot. The committed config is read with `git show origin/<primary>:…`, never from its tree. On a worker the repo belongs to Lumpcode (the git lock already excludes working in it by hand); nothing ever runs `git clean` in it (it holds `.lumpcode/worktrees/`, `.lumpcode/discovery/` and the worker's ignored files). |
| **Discovery worktree pool** | The project's `maxDiscoveryWorktrees` discovery worktree slots, the main worktree included (decision [5](#d5)). |
| **Discovery worktree slot** | A numbered place in the pool (`index`, its lock `locks/discoveryWorktreeSlots/<index>/`): slot 0 is the main worktree, slots 1 and up are `.lumpcode/discovery/<index>/`. |
| **Discovery worktree** | The folder a slot holds: dedicated, one discovery branch checked out at a time, at its latest sha, refreshed. Branch discovery reads there. |
| **Work branch** | `lump/<lump>/<branchSuffix>`, fixed by the planner (decision [4](#d4)); the branch the executor pushes. |
| **Execution worktree** | `.lumpcode/worktrees/<work branch>/`, one per LumpExecution that runs, at its final path from creation; removed after the push (decision [6a](#d6a)). |

## Types

All interfaces, file paths and writers are in [`types.md`](types.md), in the order work flows: `GroupConfig`, `LumpTrigger` in the context sourcing inputs (`GetContextListFnInput`, `ContextMatchFn`), config additions (`envFiles`, `maxDiscoveryWorktrees`), the worker folder (`WorkerState`, `ProcessOwner`, lock files, `GroupCronState`), the queues (`FileQueue`, `DueItem`, `LumpExecution` and their results, `ExecutorLeftovers` in the LumpExecution file), the planner (`DiscoveredLine`, `PlanningQueue`), the branch discovery child (`BranchDiscoveryInput`, `BranchDiscoveryResult`), `OrchestratorStatus`, `WorktreeLockReason`, private refs and worktree paths. Where this file and `types.md` differ on a name or path, `types.md` wins.

## Key decisions

One section per decision, one rule per bullet. Fields, paths and writers are in [`types.md`](types.md), which wins on names; each lock and the race it prevents: [`types.md`, Locks](types.md#locks-and-the-races-they-prevent).

### <a id="d1"></a>1. Daemons become groups, not processes

- Long-lived, per project: the supervisor and the orchestrator (three loops: tick, planner, dispatcher). Short-lived: one executor per LumpExecution, and the child processes that load user code.
- Per-daemon `desired.json` / `DaemonMeta`, keep-alive and croner go away.

### <a id="d1a"></a>1a. Supervisor and worker folder

- **Supervisor**: a tiny loop, no user code, no network. Its git use: `git --version` at start (refuses below the minimum, no lock), and local maintenance under the git lock: dead owners' mirror refs ([5e](#d5e)), stale worktrees, discovery slots and local branches ([6a](#d6a)). It keeps the orchestrator (later the followup hosts) alive and cleans dead processes' leftovers.
- **Only `start` and `restart` launch the worker** (decided 2026-12-16), detached, as today; `setup` calls the same function when the user accepts to leave a worker running. No other command relaunches it: when `desired` is `running` and no supervisor holds its lock, `worker-status` says so ("the worker should run but does not: run `lumpcode start`") and the project's other commands print a one-line warning. No systemd or launchd unit: after a reboot nothing runs until the next `start`, as today.
- **Minimum git: 2.33** (decided 2026-12-16), set by `git worktree add --lock --reason` (2.33); `worktree list --porcelain` `locked` / `prunable` lines need 2.31, `fetch --no-auto-gc` and `switch --discard-changes` 2.23. `start` checks it before launching anything (a detached supervisor's refusal would go unseen), and the supervisor checks it again at its start.
- **Lifecycle** (decided 2026-12-16):
  - An orchestrator that exits while `desired` is `running` is a crash: the supervisor relaunches it after a backoff of 5 s, doubling up to 5 min, back to 5 s once an orchestrator stayed up 10 min. `launchOrchestrator` returns the child, so the supervisor sees the exit.
  - SIGTERM or SIGHUP to the supervisor: it stops its orchestrator, then exits. It never writes `desired`; only `start`, `stop` and `restart` do.
  - Every wait on a long-lived process (takeover, `stop` once nothing drains, `restart`) is bounded: 30 s after SIGTERM, then SIGKILL.
  - Without `state.json` the supervisor exits; the orchestrator's dispatcher reads a missing `state.json` as `running` (only the supervisor launches an orchestrator on a worker).
  - The orchestrator reads `project.json` (at `origin/<primary>`), `local.json` and `state.json` once, at its start: a pushed `project.json` change or a `local.json` edit applies after `restart`.
  - At its start, before launching the orchestrator, the supervisor recovers both queues' orphans ([10](#d10)).
- **Worker folder** `~/.lumpcode/workers/<project>/` ([`types.md`](types.md#worker-folder-lumpcodeworkersproject)). `state.json` is worker state, nothing about contexts, so not a status store.
- **Every lock there uses today's `workspaceFileLock` protocol**: each attempt creates its own file named `<pid>.<startId>.<token>.lock` and holds the lock while its file is the only live one; a dead file is deleted by name, never reused, so nobody deletes a live holder's file.
- **Process locks** keep one copy of each long-lived process. A second copy exits only after the module's fail-mode re-checks still show another live file; if two copies started together both exit, `start` sees no supervisor lock holder after its launch and launches one more.
- At start, once it holds its own lock, the supervisor SIGTERMs a live orchestrator left by an earlier supervisor (no other supervisor can be alive then) and waits for it to exit before starting its own. It never touches executors.

### <a id="d1b"></a>1b. Processes, through one internal entry, never a command

- **Why processes**: (1) user code runs only in short-lived children (branch discovery, executors). Node never drops an imported ESM module, so a long-lived process that imported a lump would keep its first version (today's `daemon-stale-lumpcode-packages`); a child starts with an empty cache, and a crash, hang or memory blow-up in user code kills only that child. A branch discovery read (lump configs, `contexts`) has 15 minutes once its slot is in place (the move has its own timeout): then the planner sends SIGTERM to the child and SIGKILL after the child's abort grace plus 5 s; the slot is freed and that branch's lines are not ready for the batch, with the reason in the log. (2) The executor is detached and outlives the orchestrator, so a restart never stops a run. (3) The supervisor and the orchestrator are background processes.
- **Why one entry**: every process re-runs the same ncc bundle (`process.execPath` and the CLI entry) with `LUMPCODE_INTERNAL_ENTRY=<executor|branch-discovery|orchestrator|supervisor>` and its input as JSON on stdin. `main.ts` checks the variable before Commander (util `internalEntry`: `runInternalEntry`, `spawnInternalEntry`). No extra ncc entry, no hidden command, and every child gets the bin's environment (`LUMPCODE_LIBRARY_DIR`).
- `supervise` goes. The code states this why in a comment where the variable is read.

### <a id="d2"></a>2. Two queues, one module

- `FileQueue<T, R>` (CLI util, [`types.md`](types.md#queues)) serves `queues/due/` and `queues/execution/`, each with `queued/`, `running/`, `done/`.
- **The owner is in the file name**: `claim` renames `queued/<id>.json` to `running/<id>.<pid>.<startId>.json` in one atomic rename (one process wins; a failed rename means taken or cancelled). `enqueueClaimed` writes straight into `running/` under the caller's name (`lumpcode run`). A file is never ownerless.
- `recoverOrphans(policy)` handles `running/` files whose owner is dead ([10](#d10)). No recovery on a timeout.
- `done/` is trimmed by `logRetention`, by the supervisor's cleanup pass ([6a](#d6a)). Queue files are job records, never a status: context status stays in git.

### <a id="d3"></a>3. Tick (orchestrator, every 30 s)

- One `git ls-remote --heads origin`, no lock; on failure it keeps the last shas. It watches only `primaryBranches`.
- A watched branch whose sha changed gets its refs refreshed ([5f](#d5f)), its groups read with `git show origin/<b>:…` ([13](#d13)) and its lump names with `git ls-tree origin/<b> .lumpcode/lumps`. **No worktree, no user code, no slot move.**
- **Due groups**: `lastFiredAt` per group (`groups/<id>.cron.json`, tick only). A group is due when the cron's next occurrence after `lastFiredAt` (croner `nextRun`, paused) is past. Missed occurrences fire once; a new group starts at `lastFiredAt = now`, and a `disabled`, invalid or `duplicateId` group has its `lastFiredAt` moved to now at each tick, while a deleted group's cron state is deleted (decided 2026-12-16: re-enabling a group never fires at once); a future `lastFiredAt` is clamped to now; precision ≤ 30 s.
- **A due group writes its cycle** ([4a](#d4a)) to the due queue: one due item per lump occurrence, from the group file and lump names only. Its lumps are the union of the lump folders on every watched branch, filtered by `include` / `exclude`. `dueAt` is the scheduled occurrence; ids are `cron-<group>-<dueAt>-<cyclePosition>`. Then it writes `lastFiredAt`.
- Before writing, it skips ids already in any queue folder, so a crash between the writes never fires an occurrence twice.
- **A group with cron due items still queued or running does not fire**: the occurrence is coalesced (`lastFiredAt` advances, nothing written). Except a half-written cycle (a crash between its due items, so `lastFiredAt` still names the occurrence before it): the tick first writes that cycle's missing positions, then coalesces the new occurrence, so no lump loses its turn. The due queue never grows faster than the work and holds at most one cycle per group.
- The tick never waits for the planner.

### <a id="d4"></a>4. Planner (orchestrator, second loop): just in time

- **Wakes** on the due queue's `fs.watch`, at the end of an executor, or after its previous batch.
- **Batch**: first it recovers the due queue's orphans ([10](#d10)), so the oldest items come first after a restart. Then it claims the first *n* due items, by `dueAt`, then group id, then `cyclePosition`, where *n* = `maxParallelRun` minus the worker's LumpExecutions queued or running (counted as in [9](#d9)). *n* ≤ 0 or no item: it waits.
- **Branch discovery, per branch**: a lump's candidate branches are the watched branches where its folder exists (`ls-tree`, cached by sha). Per branch, in parallel, one child process ([5a](#d5a)) brings a slot to the branch's latest sha and loads the batch's lumps there. A branch outside the lump's `discoveryBranches`, or a `disabled` lump, gives no line (cached per sha and local config hash). Otherwise it calls `contexts` with the trigger, computes statuses and returns the `toDo` contexts with priority and `dependsOnContexts` (`DiscoveredLine`). At most `maxDiscoveryWorktrees` children run at once.
- **Under the context reservation lock only** ([6](#d6)): orphan recovery of the execution queue, exclusion of reserved contexts, then one **planning queue** per lump: its next LumpExecutions, each one line and up to `numberOfContextsPerBranch` contexts, taking each time the best free contexts across its lines ([12](#d12)); a context is runnable once its `dependsOnContexts` are `finished`, so a context never shares a LumpExecution with its dependency.
- **Branch cap** `maximumNumberOfConcurrentBranches` counts, by branch name, the union of: the `lump/<lump>/*` branches in the last `ls-remote`, those of queued and running LumpExecutions, and those of done LumpExecutions that pushed after that `ls-remote`. Unchanged: a branch whose markers are already on a non-lump branch stops counting.
- **Fill**: each due item, in order, takes the next entry of its lump's planning queue and becomes a LumpExecution (context names only, with `dueItemId`). An empty queue (no work, cap reached, no ready line [4b](#d4b)) ends the item `nothingToDo`; its share goes to nobody.
- **Group checked at the fill**: an item whose group is gone, `disabled` or no longer covers its lump ends `cancelled` with that reason. The check runs right before the item's LumpExecution is written, not before branch discovery, and uses the tick's last read (no git read), at most one tick old: an item planned in that window runs, and the next tick corrects the view.
- **Fresh at the moment of acting** (decided 2026-12-16): each step re-checks what it depends on when it acts, against the files on disk and the tick's last `ls-remote` (at most 30 s old), never a network call per action. Never plan from a read older than that `ls-remote`: a branch read (a child's `DiscoveredLine`s) is fresh when its child started after that `ls-remote` (the child resolves its target with its own, newer `ls-remote`, [5a](#d5a)) or read the sha that `ls-remote` lists; a stale read is dropped and a new child reads the branch. A read serves only the lumps it read.
- **After a restart, unseen does not mean gone**: until every watched branch has been read once (the groups and lump names of the first ticks), the planner neither claims nor cancels a due item whose group or lump it has not seen; the item waits. A sha that moved since that `ls-remote` is caught by the executor's validation ([5b](#d5b)).
- **The planner fixes the branch**: `branchSuffix` is the context name when the LumpExecution holds one, else the 8 characters after `le-` in its id (today's 12-character hash goes). Branch `lump/<lump>/<branchSuffix>`, execution worktree `.lumpcode/worktrees/<branch>/`. Neither a lump name nor a context name holds `/`, so the path is never ambiguous; `git worktree add` creates the parent folders (git 2.54).
- Validation dropping contexts keeps that branch: `makeBranchFn` (CLI-internal) returns the fixed branch and ignores the context list. `lump-plan` shows `lump/<lump>/<context>`, or a placeholder for several contexts.
- `contexts` runs here to rank lines and avoid empty runs, in the discovery worktree ([5d](#d5d)). The LumpExecution keeps its `trigger`, and the executor validates with the same one.
- **Triggers**: the due queue holds `cron` items only in this umbrella. Branch discovery calls `contexts` once per lump × branch × trigger in the batch; each due item fills from its own trigger's planning queue, with reservations shared across the batch. `keep/webhook-trigger` adds its trigger on top ([8](#d8)).

### <a id="d4a"></a>4a. Weights are a share of LumpExecutions started

- A share of LumpExecutions started, not of machine time, and no state.
- A cycle holds each lump the group covers as many times as its weight (1 to 10, default 1, reduced by their gcd), interleaved by **smooth weighted round-robin**: at each position every lump adds its weight to its counter, the highest counter wins (ties: lump name order), the winner subtracts the sum of the weights. Weights 3 and 1 give a, a, b, a. The counters live only while one cycle is computed.
- A lump with fewer free contexts than its weight gets fewer LumpExecutions; the rest of its share goes to nobody in that cycle.
- Shares are exact by construction: due items are served oldest first, in batches the size of the free capacity, and the execution queue never holds more than `maxParallelRun` worker LumpExecutions, so no context is reserved long ahead.
- A lump in two groups (the scaffolded `global` and another) appears in both cycles.

### <a id="d4b"></a>4b. A branch that is not ready does not hold the batch

- The planner waits **60 seconds** (fixed) for each branch discovery child: enough for a current slot or a move without a long `refreshCommand`, never a worker frozen behind an `npm ci`.
- A child still waiting for its slot or still moving after 60 s, or whose move failed, makes its lines **not ready**: the batch is planned without them, and the log names them.
- The child is not stopped: it finishes its move on its own timeout ([5a](#d5a), 15 minutes) and writes the marker.
- **One child per branch at a time**: a late child counts in the `maxDiscoveryWorktrees` cap, and the next batch that needs the branch waits for that child's result (again at most 60 s) instead of starting a second one, and uses that read when it is fresh ([4](#d4)).
- The skipped line comes back at the next batch with a due item of that lump, or at a `lumpcode run` (which waits on the slot lock), never with a second refresh.
- A batch is planned once: no partial batch, no extra wake when a late child ends.
- While a branch refreshes after a push, a lump with lines on several branches may run a lower-priority context from a ready line: a bounded exception to [12](#d12).

### <a id="d5"></a>5. Worktrees: a pool of discovery worktrees, the main worktree is slot 0

- **Pool**: `maxDiscoveryWorktrees` slots (`local.json`, the machine knows its disk; default `maxParallelRun`, minimum 1). Slot 0 is the main worktree, slots 1 and up are `.lumpcode/discovery/<index>/`. Disk stays bounded however many branches the globs match, and a small disk runs with the main worktree alone.
- **Slots move only on demand**, when a branch discovery or a `lumpcode run` needs a branch, never on a push alone. `ensureDiscoveryWorktreeLatest(branch)` ([5a](#d5a)) gives the slot already holding the branch, else the least recently used free slot, switched to it, else it waits (past 60 s the line is skipped, [4b](#d4b)). No slot is pinned to a branch.
- Slot 0 differs only in that it already exists and receives no `envFiles` (it is their source). A slot is created when first needed. The supervisor detaches a slot whose branch is gone on the remote (so its local branch can be pruned) and removes slots at an index at or above the pool size after `maxDiscoveryWorktrees` is lowered; it never removes slot 0 ([6a](#d6a)). A detached slot is reused like any free slot.
- **Each slot checks out its branch**: `git switch --discard-changes <b>` (created from `origin/<b>` if missing), then `git reset --hard origin/<b>` under the git lock, so it mirrors the remote, force-push included. A slot that leaves a branch keeps the local branch; coming back resets it.
- **Discovery worktrees are dedicated, the main worktree included**: only the pool writes there, and any change is discarded by the next move. No dirty check.
- **`codeBasePaths` honors every ignore file**: `getCodeBasePaths` (core) lists with `git ls-files -co --exclude-standard` (nested `.gitignore` such as `.lumpcode/.gitignore`, `.git/info/exclude`) and never enters `.git` or a nested worktree, so slot 0 sees the same files as any slot.
- `.lumpcode/discovery/` joins `/worktrees/` in the scaffolded `.lumpcode/.gitignore`; for existing projects the pool writes both to `.git/info/exclude` before its first slot.
- **Committed config** (`project.json`) is read with `git show origin/<primary>:.lumpcode/project.json` by the orchestrator, executors, `lumpcode run` and the worker commands, so whatever branch slot 0 holds never changes it. `<primary>` and `projectName` come from `project.json` and `local.json` on the main worktree's disk (`local.json` wins), as today: `project.json` is on every branch, so the branch slot 0 holds does not change them. Worker-local ignored files (`local.json`, `envFiles` sources) stay on that disk across switches.

### <a id="d5a"></a>5a. One lock per slot, held by the process that moves and reads it

- A branch discovery child (the orchestrator's or a `run`'s) takes its slot's lock itself, never the orchestrator for it, so a dead orchestrator never frees a lock while its child still writes. It moves the slot, reads (configs, `contexts`, statuses), then releases.
- **`ensureDiscoveryWorktreeLatest(branch)`**, one module: picks the slot ([5](#d5)), takes its lock, resolves the target itself (`ls-remote`, so a move never goes backwards). The marker `lumpcode-refreshed` in the slot's private git dir records the branch and sha of the last finished refresh. Equal to the target: nothing to do. Else: refresh the branch's tracking ref ([5f](#d5f)), create the slot (`git worktree add -B <b> <path> origin/<b>`) or switch and reset it (git lock), copy `envFiles` ([5c](#d5c)), run `refreshCommand` with the git lock released and `LUMPCODE_PROJECT_ROOT` set to the main worktree, write the marker.
- So the refresh runs once per new commit, a second process needing the branch finds it current, and a move that died midway is redone by the next holder.
- After its move the child reads even if a newer commit arrived; the executor reloads the latest sha anyway ([5b](#d5b)), so a busy branch is never starved.
- **Lock order**: context reservation lock, then slot lock, then git common-dir lock; taken in that order, released in reverse, never an earlier one while holding a later one.
- **One timeout per move**: 15 minutes (fetch, reset, `envFiles`, `refreshCommand`), today's refresh timeout. A failed or timed-out move skips the branch ([4b](#d4b)); the next discovery that needs it retries (no backoff).
- **Two processes, one branch no slot holds**: both may lock two different free slots. Under the git lock, before `worktree add` or `switch`, a move checks whether another worktree already has the branch checked out; if so it releases its slot and picks again (it then finds the holder and waits for its lock), never fails. A worktree outside the pool holding the branch fails the move (`reset`).
- **A move stops before its slot is freed**: a timeout or a signal aborts the move (the `refreshCommand` process group is killed), and the slot lock is released once the move has stopped, after at most a short grace (a fetch does not watch the signal). A branch discovery child handles SIGINT, SIGTERM and SIGHUP this way, then exits.
- The tick never moves a slot; executors never touch discovery worktrees.

### <a id="d5b"></a>5b. Executor: always the latest workflow

One process per LumpExecution (started by the dispatcher, or the `run` process itself, [7](#d7)):

1. Refresh the remote-tracking refs ([5f](#d5f)). `claimExecutionWorktreePath(path)` with no lock held ([6a](#d6a)); busy: the LumpExecution ends `failed` ("worktree busy"). Then, under the git lock, one call: `git worktree add --detach --lock --reason <WorktreeLockReason> <path> <latest discovery sha>`, never an unlocked moment; a path taken meanwhile makes `add` fail ("worktree busy"). The path is final: the planner fixed the branch.
2. Copy `envFiles`, run `refreshCommand`.
3. In the executor itself (a fresh process holds no user code yet): load the config and call `contexts` again with the same trigger, **before the switch**, so the config and `files()` read the discovery branch; compute statuses.
4. **Validate** each reserved context: still exists, still `toDo` (markers in the local tracking refs, so a push that just landed counts), `dependsOnContexts` finished; take its current variables. Invalid ones are dropped; none left: `nothingToDo`. No re-ranking.
5. Under the git lock: `git switch -C lump/<lump>/<branchSuffix> origin/<baseBranch>`, then **always run `refreshCommand` again** (covers a tree changed by the switch, usually quick).
6. Run the workflow on exactly the validated contexts.

A non-deterministic `contexts` (a context named after the date) fails validation and is replanned.

### <a id="d5c"></a>5c. `envFiles`

- Globs relative to the main worktree, in `project.json`, overridable in `local.json` (for example `[".env", ".env.*", "**/.env", ".npmrc"]`, default empty), copied from the main worktree into every worktree Lumpcode creates: a slot on each move (not slot 0), an execution worktree at creation. Copies, not symlinks.
- Matched against `git ls-files -o -i --exclude-standard --directory` in the main worktree: a directory ignored as a whole (`node_modules/`, `.lumpcode/worktrees/`, `.lumpcode/discovery/`) is one entry, never entered nor matched, so copies in other worktrees are never copied again. A file inside one is copied only when written as its full path.
- Only files ignored in the target branch are copied; a tracked file is never overwritten (warning).
- An executor copies them at the discovery sha, then checks again after the switch to `origin/<baseBranch>`: a copied file the base branch does not ignore is removed before the workflow (warning), so it is never committed.
- **Preparing a worktree is the worker's job**: config, imports and context sourcing load before any workflow code ([5a](#d5a), [5b](#d5b) steps 2 and 3), so `envFiles` and `refreshCommand` must provide what they need: `.env` files, dependencies (`npm install`, not `npm ci`, which deletes `node_modules` on each move), a build the config imports. What only the workflow needs (seeding, generated files) stays in the workflow: `postSetupWorkspaceFn` until `lean-api`, then `once(fn, key)`.
- Until `lean-api`, `postSetupWorkspace*` keeps `workspaceStrategy` in its input, always `'worktree'` on a worker, so templates gated on it keep running.

### <a id="d5d"></a>5d. Files read during execution

- The config and its imports load at the latest discovery sha ([5b](#d5b)). When `baseBranch` differs, files the workflow loads lazily come from `baseBranch` after the switch, or are missing. Documented: such a lump loads what it needs at startup.
- **The tree the config is loaded from** is what the config, `codeBasePaths` (`getCodeBasePaths` with `cwd = dirname(localConfigFolderPath)`), `projectRootFromConfigUrl` and the cwd point to: the slot when planning, the execution worktree (before the switch) when executing. `lean-api`'s `ContextsInput.projectRoot` will be that tree.
- `WorkflowInput.projectRoot` stays and means the main worktree, for worker-local ignored files only. A read-only `workerFiles` API may deprecate it later.

### <a id="d5e"></a>5e. Fetch outside the git lock

- The network never holds the git lock. Every fetch goes through [5f](#d5f) into private refs only: `git fetch --no-write-fetch-head --no-auto-gc --refmap= origin +refs/heads/<b>:refs/lumpcode/mirror/<pid>-<startId>/<b>`. `--refmap=` is required, or git also updates `refs/remotes/origin/<b>` outside the lock (checked with git 2.54).
- Private refs carry their owner in their name; the transaction that applies them deletes them, and the supervisor deletes dead owners' refs (git lock, at start and on each pass), so a crash leaks nothing.
- **Push stays under the git lock**, as today (git updates the tracking ref at the end of a push). To check at implementation: pushing outside the lock.

### <a id="d5f"></a>5f. Remote-tracking refs stay current

- Statuses read `refs/remotes/origin/*` (a marker on the base branch: `finished`; on a `lump/*` branch: `branchPushed`). One function, `refreshRemoteTrackingRefs(branches?)`, keeps them current.
- It compares `ls-remote` with the local tracking refs; nothing differs: nothing to do. Else it fetches without the lock ([5e](#d5e)), then under the git lock applies one `git update-ref --stdin` transaction: move changed refs, delete refs of branches gone from the remote (the `--prune` equivalent, within the filter), delete its mirror refs. The transaction is conditional (`update <ref> <new> <old>`, `delete <ref> <old>`, `create <ref> <new>`), so it cannot conflict while the lock is held.
- **Never fails on a conflict, never goes back**: the tracking refs are read before `ls-remote` (so a branch pushed while it runs is not classed as gone) and again under the lock; a ref that changed meanwhile (a push, another refresh) is newer and left alone, caught up by the next refresh. No ancestor check; a force-push applies like any change. So a just-pushed `lump/*` ref is never deleted.
- `refs/remotes/origin/HEAD` (a symref) is excluded: deleting it would delete its target.
- **A failed refresh never means "every context `toDo`"** (today's fallback): the executor ends `failed` ("cannot read the remote state") without validating; in a move it is a failed move ([4b](#d4b)).
- Callers: `lumpcode run` before planning; the tick when something changed (refs at most 30 s old); a slot move, for its branch; the executor at step 1, with its own `ls-remote`. Without it, a merge into another base branch or a closed branch would never change a status.
- A fetch that fails because a branch listed by `ls-remote` was deleted meanwhile lists the remote again and retries once with the branches still there.

### <a id="d5g"></a>5g. Which branch each worktree checks out

- Git refuses one local branch in two worktrees (checked with git 2.54; true since worktrees exist), but any number can sit detached on one sha.
- **A discovery branch is checked out only in the slot that holds it**. An execution worktree is detached in steps 1 to 4 and checks out its own `lump/<lump>/<branchSuffix>` from step 5, created from `origin/<baseBranch>`.
- That branch is unique: one context name (two live LumpExecutions never share a context, [6](#d6)) or the LumpExecution's id. A leftover at its path is cleaned at step 1 unless a live owner holds it (then "worktree busy"); a followup worktree holds a `branchPushed` context, never replanned. If a guarantee breaks anyway, git refuses the `switch` and the LumpExecution ends `failed`.

### <a id="d6"></a>6. Reservation = job records

- **One source**: a context is reserved while it appears in an execution-queue file in `queued/` or `running/`. Key: lump + context name, never the branch.
- The execution worktree's lock reason is ownership only, never a reservation. Once a LumpExecution is done, its contexts are `branchPushed` in git or really `toDo`.
- Every `queued/` and `running/` file reserves: orphans are recovered just before the exclusion ([10](#d10)), so no separate liveness check.
- **Only planner code reserves, under the context reservation lock** (orchestrator's planner and `lumpcode run` alike). It covers only the reservation step (execution orphans, exclusion, planning queues, fill, enqueue), never branch discovery, which runs before it under slot locks.
- A context reserved by someone else between discovery and the lock is excluded there; one finished meanwhile fails validation at execution ([5b](#d5b)).

### <a id="d6a"></a>6a. Execution worktree cleanup

- **The executor cleans up after itself**, on every exit path (push, failure, cancel, clean stop): it unlocks and removes its worktree and deletes its local `lump/…` branch, **before** completing its queue file, so a replanned context never finds the path held. Later, `followup` recreates the worktree on demand.
- **Whoever does the work owns the claim**: the executor runs the workflow and the push, and its pid is in its `running/` file name, so an orphaned file never has a live process that can still push.
- **Stale worktree** = unlocked under `.lumpcode/worktrees/`, or its owner (lock reason) is dead and there is no followup record. On each pass the supervisor first runs `killExecutionLeftovers` for every dead executor, the worker's or a `run`'s, then removes stale worktrees, so it never removes a folder a dead run's agent still writes to. It lists them with `git worktree list --porcelain` (lock reasons are C-quoted) and reads a worktree's lock state and removes it in one git-lock section.
- **Discovery slots** (supervisor, each pass, under each slot's lock, skipped while held): a slot whose branch is gone on the remote is detached; slots beyond the pool size are removed; slot 0 never.
- **Retention** (supervisor, each pass): `logRetention` trims `worker.log`, transcripts, history and both queues' `done/` on a worker; `run` keeps trimming its own as today.
- **Local branch pruning** (supervisor, each pass, git lock, after the slots): delete local branches checked out in no worktree that are `lump/*` or have a gone upstream. Never a branch with no upstream, or one checked out. Slots create their branches from `origin/<b>`, so each tracks its upstream. Until then, a leftover `lump/…` is overwritten by `switch -C`.
- **`claimExecutionWorktreePath(path)`** is the only way to get an execution worktree path (executors now, followup later). It reads the owner without the git lock. No owner: free. Live owner: busy. Dead owner or no lock: `killExecutionLeftovers`, then free (a run already in `done/` leaves only its worktree to remove). Slots do not use it ([5a](#d5a)).
- **Agent calls** run in their own process group (or systemd scope on Linux), inherited by their children; the executor lists them in its `running/` file (`ExecutorLeftovers`). Nothing kills the executor's own group.
- **`killExecutionLeftovers`** replaces `killDaemonLeftovers`. It kills the listed calls whose start id still matches, then removes the worktree only if its lock reason still names the dead LumpExecution (a path belongs to a branch and may already hold a new run). It changes no queue file, takes the git lock itself (never called holding it), and tolerates a run already cleaned. Callers: the supervisor, `claimExecutionWorktreePath`, `run` and `start` (dead `run`, no supervisor while stopped), the executor on a clean stop (Ctrl-C reaches only the executor, which relays it).
- Known limit: a process that leaves its group on purpose escapes on macOS; a systemd scope catches it on Linux, as today.

### <a id="d7"></a>7. `lumpcode run` is independent of the worker

- Worker running or stopped, `run` plans and executes in its own process with the same planner, executor and `FileQueue` modules. No due item; nothing for the orchestrator to follow.
- It refreshes refs ([5f](#d5f)) and runs branch discovery in a child ([5a](#d5a)) **without** the context reservation lock, so a long move never freezes the worker's planning, and the `run` process loads no user code.
- **Under the context reservation lock**: recover orphans ([10](#d10)), exclude reserved contexts, check the branch cap as [4](#d4) counts it (reached: error naming the cap and the open branches), write its LumpExecution with `enqueueClaimed`. Then it releases the lock and executes it itself ([5b](#d5b), trigger `'run'`), transcript live in the terminal.
- **At most one LumpExecution**: the line of `--discoveryBranch`, else the best line ([12](#d12)); up to `numberOfContextsPerBranch` contexts, or the one `--contextName`. Not counted in `maxParallelRun`.
- A context held by a LumpExecution the worker left queued (after `stop`) is skipped, and `run` names `lumpcode cancel`.
- **Abort**: Ctrl-C, SIGTERM or SIGHUP cancel its LumpExecution as `cancel` would ([16](#d16)). After a hard kill, its file is an orphan, dropped by the next planning, dispatcher or `start` ([10](#d10), [6a](#d6a)).
- **No user code in the `run` process**: today's in-process config preload goes; its warnings come from the branch discovery child.
- **Inspection commands** (`lump-plan`, `lump-status`, `context-status`) read through the same child on a slot at the lump's discovery branch (moved if behind), in dedicated mode, never from the main worktree's disk.
- Shared mode is unchanged (no queues, today's locks, current tree). Options: today's `--discoveryBranch` and `--contextName`; new options and several LumpExecutions per `run` come with `keep/run-parameters`. The lock `fail` / `wait` split goes.

### <a id="d8"></a>8. Webhook trigger: not in this umbrella

`keep/webhook-trigger` adds it later on top of the due queue, additively (its memo lists what it adds); nothing here prepares it.

### <a id="d9"></a>9. Dispatcher (the orchestrator's third loop)

- A loop, not a process: no user code, no git; a separate process only added a lock, a log prefix and a restart window.
- Watches `execution/queued/` and executor exits; starts a detached executor with the LumpExecution id. **The executor claims its own file** ([2](#d2)) and exits if the claim fails.
- Starts executors while running < `maxParallelRun` (`local.json` or `start --maxParallelRun`; no per-group cap). Running = the worker's `running/` files (with a `dueItemId` and a live owner; a `run` LumpExecution is not the worker's) plus executors started but not yet claimed (in memory). A restart in that window may start two executors for one file; one claim wins.
- An executor that exits before claiming its file (a broken `project.json`, a failed spawn) is started again after 5 s, doubling up to 5 min; other files go first meanwhile. After 5 such exits the LumpExecution ends `failed` with the reason.
- While the orchestrator is down, no executor starts; running ones go on.

### <a id="d10"></a>10. Orphans

- An orphan is a `running/` file whose owner (pid and start id in the name) is dead. A restart orphans only the restarted process's own files: executors own theirs, so a restarted orchestrator orphans only the due items its planner held.
- **Who recovers**: the planner (due queue before its batch, execution queue under the context reservation lock), `lumpcode run` (under that lock, before it plans), the dispatcher (execution) and the supervisor at its start. Each checks at start and on each loop. Recoverers run concurrently: a file already moved or completed is skipped, ENOENT tolerated.
- **Due item**: re-queued. One that already has a LumpExecution with its `dueItemId` goes to `done/` with it, so nothing runs twice.
- **LumpExecution**: `killExecutionLeftovers` ([6a](#d6a)) first, then `done/` as "orphaned: executor died". No automatic retry (a dying executor is often out of memory or failing its refresh; retrying would loop). Its contexts stay `toDo` and a later batch replans them; `run` shows the failure.

### <a id="d11"></a>11. A discovery branch that moved while a LumpExecution waited

Not a reason to drop it: the executor loads the latest workflow and validates ([5b](#d5b)).

### <a id="d12"></a>12. Lines of one lump are ranked by priority, strictly

- A line whose contexts always have better priority always wins; with one due item of the lump per batch, the other line waits, by design (the author sets priorities).
- Ties: the first line in the order of the lump's `discoveryBranches`, glob matches sorted by name. No rotation, no per-line state, no age factor (it would let low priority overtake high).
- Several due items of the lump in a batch each take the best free contexts across all lines. Exception: a line not ready is skipped ([4b](#d4b)).

### <a id="d13"></a>13. Group file

- `.lumpcode/groups/<id>.{json,yml,yaml}` (id = file stem, `[a-zA-Z0-9_-]+`), `GroupConfig` in [`types.md`](types.md#group-file), `$schema` `groupConfig.schema.json`, validated with Zod; an invalid file is skipped and reported.
- **Data, not code**: a stated exception to TypeScript first (scheduling config, read without a refresh). TypeScript groups can come later.
- Read by the tick with `git show <sha>:…` (no worktree, no refresh, no user code, cached by sha), so a group change applies even while the branch's refresh is broken. A failed fetch keeps the last groups read.
- **Where**: on every watched branch, keeping only files whose `discoveryBranch` (required, exact) equals the branch read. Copies on other branches are inert (debug log), so deleting or disabling a group on its branch stops it. The same id on two branches is an error: the group does not run.
- `discoveryBranch` says where the group is defined, not where its lumps run: a group covers its lumps on all their discovery branches.
- `include` / `exclude`: globs (omitted = all lumps). `weights`: exact names, 1 to 10 (missing = 1; a lump outside the group is a warning). A daemon's `maxRunsPerTrigger` is ignored with a warning.
- `cron`: a string (UTC) or `{ expression, timezone? }`, one schedule per group. Omitted: every 5 minutes (today's daemon default). `disabled: true` stops a group. `webhook` comes with `keep/webhook-trigger`; `run --group` with `keep/run-parameters`.
- Later, maybe: a per-group concurrency cap (counted by the dispatcher per `groupId`); a cycle is not one.

### <a id="d14"></a>14. Worker lifecycle commands

- The worker is the project's fixed set of processes; groups are config, so `--daemonId`, `--include`, `--exclude`, `--cronSetup` and `--superviseOnly` go.
- **`start`** starts the supervisor (already running: no-op, said). It does not check the main worktree: its first move discards changes, including a legacy `checkout` daemon's branch. Keeps `--maxParallelRun` (overrides `local.json`): `start` writes it in `state.json`, and without the option writes none, so `local.json` applies; the orchestrator reads `state.json` at its start, else `local.json`, and uses that value everywhere (planner, dispatcher, discovery pool). `--foreground` goes (decided 2026-12-16): `start` then `worker-log`, which follows, does the same. Live 0.11 processes refuse `start` ([17](#d17)).
- **`stop`** drains: no new executor, running ones finish (push included), then everything stops. It writes `desired: stopped` and returns at once when executors still run ("draining: N executors running, the worker stops when they end; `worker-status` to follow"); with none, it waits for the long-lived processes to exit (30 s, then SIGKILL) and says stopped. With no supervisor lock holder, it still SIGTERMs a live orchestrator; the execution queue stays on disk for the next `start`. It never waits for or touches a `lumpcode run`. `--force` makes the worker's executors stop cleanly (agent calls killed, worktree removed, `cancelled`, contexts `toDo`); one that does not exit in time is killed and becomes an orphan ([10](#d10)). An executor started but not yet claimed may be missed; the next `start` cleans it.
- **How the drain works**: the dispatcher re-reads `state.json` each loop; `desired: 'stopped'` means no new executor. The supervisor re-reads `desired` at start and on each pass; once `stopped` and no worker executor is alive, it re-reads `desired` one last time while holding its lock, then stops the long-lived processes. A `start` during the drain writes `running` and finds the supervisor alive ("already running"): the supervisor reads `running` and goes on, so the drain is cancelled.
- **`restart`** restarts the long-lived processes, supervisor included, each new one after the old one exits (so a new CLI version takes over); running executors go on. Order: SIGTERM the supervisor and wait for it (it stops its orchestrator), SIGTERM a live orchestrator still left, then launch as `start` does. It keeps the `maxParallelRun` stored in `state.json` unless given a new one: after `start --maxParallelRun N`, a `local.json` change to `maxParallelRun` applies only after `stop` then `start` without the option. Use it after `npm i -g lumpcode` or a `local.json` edit.
- Stopping one group means disabling or deleting its file, then pushing. A worker-local override (disabled group ids in `local.json`) is a likely follow-up.
- `worker-status` shows the worker as running when the supervisor lock names a live process and `desired` is `running`; as draining when `desired` is `stopped` and the supervisor is still alive (with the executors it waits for); as stopped when no supervisor is alive and `desired` is `stopped`; and says "should run but does not" when `desired` is `running` and no supervisor is alive.

### <a id="d15"></a>15. Observation commands

- **`worker-status`** (replaces `daemon-status`; `--json`): processes (up, pid, CLI version), capacity (worker LumpExecutions running / `maxParallelRun`; `run` ones apart), groups (id, branch, cron, next and last fire, state), watched branches, discovery worktree slots (branch, refreshed sha, held, last move error), the due queue (oldest first), the execution queue (position; running ones with lump, contexts, branch, start time). Finished LumpExecutions are not shown.
- **`worker-log`** (replaces `daemon-log` and `supervisor-log`): one log; each line prefixed by a fixed process name, never a pid: `supervisor`, `orchestrator:tick`, `orchestrator:planner` (with its branch discovery children), `orchestrator:dispatcher`, `executor <lumpExecutionId>`. `--process` filters (`--process orchestrator` matches its sub-prefixes), `--execution <id>` keeps every line quoting that id; today's flags stay (follow, `--noFollow`, `--lines`, `--json`). Lines always quote the LumpExecution or due item id.
- **Two streams per LumpExecution**: the transcript (agent output, per `writeTranscripts`) and the executor's operational lines (claim, refresh, validation, switch, commit, push, errors), always in `worker.log`, one append per line; the dispatcher logs each executor's lifecycle (claimed, pid, exit code). `lumpcode run` prints its lines in the terminal and writes no `worker.log`.
- `--verbose` stays: `start --verbose` is stored in `state.json` and passed to every process; `verbose` in `local.json` works as today.
- **`transcript`**: `--execution <id>` (default the latest of `--lumpName`), `--list`. With `writeTranscripts: false` there is none, and it says so.
- **`dashboard`**: the `worker-status` view as a page.

### <a id="d16"></a>16. `lumpcode cancel <id>`

- Ids from `worker-status`; a unique prefix is enough.
- A queued LumpExecution or due item goes to `done/` as "cancelled"; a cancelled LumpExecution's contexts are no longer reserved.
- A running LumpExecution: SIGTERM; the executor stops the agent, pushes nothing, removes its worktree and branch, ends "cancelled", contexts `toDo`. Already pushing: it finishes the push and ends "cancelled after push".
- A due item in a batch being planned cannot be cancelled until the batch ends (at most 60 s plus the reservation step); cancel its LumpExecution then.
- `--lumpName <name>`: every queued due item and every queued or running LumpExecution of the lump. `--force`: SIGKILL an executor that does not stop ([10](#d10) applies).
- Cancelling does not remove the work: a later batch can replan it. To stop for good, disable the lump or finish the context (`context-status --setToFinished`); `cancel` says so.

### <a id="d17"></a>17. Migration from daemons

Part of the 0.12.0 breaking release: a "Daemons become groups" section in `DOCS/reference/migrate-0-12.md`, no compatibility adapter.

- **Daemon files are no longer read.** When the primary branch has no group and `.lumpcode/daemons/` is not empty at `origin/<primary>` (`git show`), `start`, `worker-status` and `worker-log` warn and link to the section.
- **The section** gives the mechanical conversion (move to `.lumpcode/groups/`; `cronSetup` becomes `cron`; `discoveryBranch`, `include`, `exclude`, `disabled` unchanged; a daemon's `maxParallelRun` is dropped), the group equivalent of the old `global` daemon, and a ready-to-paste agent prompt that converts and opens nothing. An omitted `cronSetup` needs nothing: a group's default is the same 5 minutes. One warning: a group covers its lumps on every discovery branch, so a daemon filtered by branch widens. No conversion command.
- A worker without groups schedules nothing; `worker-status` says only `lumpcode run` starts work.
- **Scaffold** (`setup`, `project-setup`) writes `.lumpcode/groups/global.json` (`{ "discoveryBranch": <primary> }`, all lumps, every 5 minutes) and says it must be committed and pushed.
- **Removed commands and options fail with their replacement named**: `daemon-status` → `worker-status`; `daemon-log`, `supervisor-log` → `worker-log`; `start --include` / `--daemonId` / `--cronSetup` / `--exclude` / `--superviseOnly` → "commit a group"; `start --foreground` → "`start` then `worker-log`". No aliases.
- **`workspaceStrategy` is removed**: on a worker every LumpExecution has its own execution worktree and the main worktree is slot 0. The key gives a warning and is ignored. Repos that cannot use linked worktrees cannot run a worker. Shared-mode `run` still uses the current checkout. The page also says the main worktree is dedicated ([5](#d5)) and introduces `maxDiscoveryWorktrees`.
- **Legacy processes after `npm i -g`** (ticket `supervisor`): `start` finds live files under `~/.lumpcode/daemons/<project>.*` and refuses, asking for `stop`, which stops legacy daemons and supervisor (SIGTERM, same wait as today) and removes their files; `start` removes dead ones.
- Branches and markers are unchanged. Legacy `worktree`-strategy worktrees are unlocked, so the first `start` removes them as stale.

## Process map

| Process | Lifetime | User code | Git | Role |
| --- | --- | --- | --- | --- |
| Supervisor | Long, launched by `start` and `restart` | No | `--version`, local maintenance under the git lock | Keep the others alive, clean leftovers |
| Orchestrator: tick | Long | No | `ls-remote`, [5f](#d5f) refresh, `git show` of groups, `ls-tree` | Shas, groups, due groups → due items |
| Orchestrator: planner | Long | Only in branch discovery children (`refreshCommand` of a move, lump configs, `contexts`) | In branch discovery children: fetch of a slot's branch (no lock), then `switch` and `reset --hard` under the git lock | Due items → LumpExecutions, a batch the size of the free capacity |
| Orchestrator: dispatcher | Long (a loop of the orchestrator) | No | No | Execution queue → executors within capacity |
| Executor | One LumpExecution | Yes, in itself (it is a fresh process) | Worktree, revalidation, switch, commit, push | Execute exactly the reserved contexts |
| `lumpcode run` | One LumpExecution, in the user's terminal | Branch discovery in a child, then in itself as an executor | [5f](#d5f) refresh, a move if needed, then as an executor | Plan and execute one LumpExecution, independent of the worker (decision [7](#d7)) |

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `queue-and-locks` | 20 | — | `FileQueue`, process, context reservation and discovery worktree slot locks ([1a](#d1a), [2](#d2), [5a](#d5a), [6](#d6)) |
| `ref-refresh` | 20 | — | `refreshRemoteTrackingRefs(branches?)`: fetch into mirror refs, one transaction ([5e](#d5e), [5f](#d5f)) |
| `executor` | 20 | `queue-and-locks`, `ref-refresh` | The executor, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `branchSuffix`, operational logs ([5b](#d5b)–[5d](#d5d), [5g](#d5g), [6a](#d6a)) |
| `independent-run` | 20 | `executor` | `lumpcode run` on the planner and executor code, and the discovery worktree pool module `ensureDiscoveryWorktreeLatest` ([5](#d5), [5a](#d5a), [7](#d7)) |
| `orchestrator` | 21 | `independent-run` | Tick, groups, cron, planner, weights, branch discovery on the pool (main worktree as slot 0), dispatcher, `OrchestratorStatus` (3–[5a](#d5a), 9, 11–13) |
| `supervisor` | 21 | `orchestrator` | Supervisor, `state.json`, cleanup order, `startWorker`, `stop` / `restart` mechanics, legacy 0.11 processes ([1a](#d1a), [6a](#d6a), [10](#d10), [14](#d14), [17](#d17)) |
| `worker-commands` | 21 | `supervisor` | Worker observation commands, removed commands and options, dashboard, worker E2E scenarios (14–16) |
| `planner-followups` | 21 | `supervisor` | Fresh at the moment of acting, a half-written cycle resumed, a re-enabled group ([3](#d3), [4](#d4)) |
| `migration-and-docs` | 21 | `worker-commands`, `planner-followups` | Migration, docs, website, skill, this repo's group, VM script ([14](#d14), [17](#d17)) |

Each ticket removes the code and the tests of what it replaces (below), so the tree never keeps two implementations. After `independent-run`, `run` works without a worker.

## What is removed

| Removed | Replaced by | Ticket |
| --- | --- | --- |
| Commands `daemon-status`, `daemon-log`, `supervisor-log`, `supervise` and the per-daemon options of `start`, `stop`, `restart` (`--daemonId`, `--include`, `--exclude`, `--cronSetup`, `--superviseOnly`; `stop`'s `stopAllProjectDaemons`) | `worker-status`, `worker-log`; `start`, `stop`, `restart` rewritten for the worker | `worker-commands` |
| Daemon configs (`.lumpcode/daemons/*.json`, `daemonConfig.schema.json`) and their utils (`daemonConfigFile`, `discoverDaemonConfigFiles`, `reconcileDaemonConfigFiles`, `daemonsDirPath`, `resolveDaemonId`, `daemonFileBaseName`) | Groups, `groupConfig.schema.json` | `orchestrator`, `migration-and-docs` |
| Per-daemon tick and scheduling (`daemonTickScheduler`, `daemonSchedulerFiles`, `startDaemonDesired`, `launchStartDaemon`, `validateDaemonLaunch`, `assertDaemonStartAllowed`, `listRunningProjectDaemons`, `resolveDaemonCommandScope`) | Tick, planner, dispatcher (orchestrator loops) | `orchestrator` |
| Dedicated-mode discovery (`discoverDedicatedLumpsForScanBranch`, `scoreDedicatedLumpLine`, `reorderDedicatedLumpLines`, `preflightDiscoveryBranchWithLock`, `runPreflight`, `runProjectPreflight`) | Branch discovery on the discovery worktree pool | `orchestrator` |
| Per-daemon supervisor and meta (`ensureProjectSupervisor`, `runSuperviseLocalPass`, `daemonLiveMeta`, `installDaemonProcessGuards`) | Supervisor, process locks, `state.json` | `supervisor` |
| `start --foreground` and the in-process path of `launchOrchestrator` | `start`, then `worker-log` | `supervisor` |
| 0.11 helpers kept for stopping live 0.11 processes (`supervisorPaths`, `readDaemonMeta`, `readDaemonPidIfAlive`, `stopDaemon`, `resolveDaemonPaths`, `killDaemonLeftovers`), `spawnDetachedLumpcodeWithPidFile`, `claimPidAndWriteMeta` | `legacyDaemonProcesses` (inlined), `killExecutionLeftovers` | `worker-commands` (the last two), `migration-and-docs` (the rest) |
| `makeLockedRefreshRemoteTrackingRefsFn` (full fetch) | Ref refresh ([5f](#d5f)) | `ref-refresh` |
| `workspaceStrategy` (`checkout`, `worktree`) and its branches in `makeLumpWorkspaceFns`, `runLumpFromJsConfig`, `runLumpFromLumpName`, `planLumpFromJsConfig` | One execution worktree per LumpExecution | `executor` |
| The lock `fail` / `wait` split of `run` | Reservation by queue files | `independent-run` |
| Multi-context branch hash (`contextListBranchSuffix`) | `branchSuffix` | `executor` |
| Unit tests of every removed util; E2E `daemon-scenarios`, `git-driven-daemon-configs` and harness `daemonHelpers` | Worker E2E scenarios (acceptance criteria) | each ticket; E2E in `worker-commands` |

The exact list is checked against the code when each ticket starts: a util still used by `run` or shared mode stays.

## Acceptance criteria

E2E on real temporary repos (a bare remote and the CLI bundle):

- The orchestrator killed (`kill -9`): the supervisor restarts it. The supervisor killed: nothing relaunches it, `worker-status` and the other commands say so, and `start` brings it back. Either way no context runs twice, no due item is lost, leftovers are cleaned.
- An executor killed mid-run: its agent processes die, its worktree is removed, its contexts run again in a later batch.
- `stop` drains (a running LumpExecution pushes), then `start` resumes the queue; `stop --force` cancels.
- `npm i -g` of a new version, then `restart` while an executor runs: the executor finishes; the new processes take over.
- Network cut, then restored: runs fail cleanly, nothing is stuck, work resumes.
- Two `lumpcode run` of the same lump at once, and a `run` while the worker runs: no context runs twice; `maxParallelRun` counts only the worker's runs.
- A force-push on a discovery branch: the discovery worktree slot follows it.
- More discovery branches (globs) than discovery worktree slots: every line is planned, slots are reused, disk stays at `maxDiscoveryWorktrees` discovery worktrees, the main worktree included.
- `maxDiscoveryWorktrees: 1`: the worker runs with the main worktree alone as discovery worktree, moving it between branches; `project.json` is still read at `origin/<primary>`.
- A change left in a discovery worktree slot, the main worktree included, is gone after its next move; each slot has its branch checked out, at the remote's latest sha.
- Execution worktrees present: the same contexts are planned from slot 0 and from another slot (no phantom context from nested worktrees).
- A new worktree gets the main worktree's `.env` files, and none from `node_modules`, `.lumpcode/worktrees` or `.lumpcode/discovery`.
- `lump-plan`, `lump-status` and `context-status` on a worker show the lump's discovery branch while slot 0 holds another branch.
- After many runs, no local `lump/*` branch is left outside a worktree; a discovery branch deleted on the remote loses its local branch at the next supervisor pass.
- `maximumNumberOfConcurrentBranches` reached: the worker plans nothing more for that lump; `run` exits with an error.
- A repo with daemons and no group: the warning links the "Migrate to 0.12" section; `setup` adds the global group.

## Open questions

1. `refreshCommand` skip key (for example the hash of `package-lock.json`); a refresh that updates submodules writes `.git/modules` outside the git lock.
2. Execution worktrees are bounded by `maxParallelRun` only (plus a `lumpcode run`); discovery has `maxDiscoveryWorktrees` ([5](#d5)). No slot is pinned to a branch (decided 2026-12-14). A shared dependency store (copy-on-write) is the next disk saving.
3. Template worktree: clone a prepared worktree's dependencies copy-on-write (APFS, btrfs, XFS).
4. ~~Minimum git version.~~ Decided: 2.33 ([1a](#d1a)).
5. Version skew after `npm i -g`: restart long-lived processes when the installed binary changes.
6. Followup on top of this: worktree hand-over (lock reason rewritten with the host pid and start id), host relaunch by the supervisor, removing idle followup worktrees and recreating them on the next event (through `claimExecutionWorktreePath`, [6a](#d6a)), followup hosts and capacity.
7. Same context name on two lines with different `baseBranch`: both map to `lump/<lump>/<name>` (already true today).

## Follow-ups outside this umbrella

- To settle while implementing (final review, minor or self-healing):
  - `postTeardownWorkspace*` hooks (where `openPrPostTeardown` lives) run in the executor before its worktree is removed, on `cancel` and `stop --force` too; skipped on orphan cleanup.
  - `keepHistory` files go to the main worktree (as transcripts), never to the execution worktree, which is removed.
  - `local.json` `disabled` (pause every lump on this worker) still applies, through the local config hash.
  - Network down for hours: each cycle starts executors that fail at step 1 (noisy `done/`); consider skipping cycles while `ls-remote` fails.
  - Version skew after `npm i -g` (open question 5): any command warns when the running processes' `cliVersion` differs.
  - A renamed group restarts its cron history (its old cron state is deleted with the old file, [3](#d3)).
  - The dispatcher picks LumpExecutions in creation order (FIFO); say it, since it shapes weight shares in practice ([4a](#d4a)).
  - `start` stays refused in shared mode (today's `sharedModeNoDaemon`).
- An executor that dies after its push but before completing its file is reported "orphaned" instead of "pushed"; harmless (the marker is on the remote). Recovery could check the remote branch to report it right.
- Document the files-read rules ([5d](#d5d)) in `migration-and-docs`; `lean-api` docs add `ContextsInput.projectRoot` (the tree the config is loaded from).
- systemd and launchd units: reboot survival, `KillMode=process` so a service restart keeps executors, `start` / `stop` / `restart` driving the unit, `loginctl enable-linger`, WSL with systemd enabled.
