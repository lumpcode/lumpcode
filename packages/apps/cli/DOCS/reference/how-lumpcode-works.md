# How Lumpcode works

Under the hood of a dedicated worker: its internal processes, file queues, worktrees, and log prefixes. You do not need any of this to author lumps or run a worker day to day; read it when debugging `lumpcode worker-log`, inspecting `--json` output, or contributing to Lumpcode.

## Worker processes

A running worker (`lumpcode start`) is a small set of cooperating processes with its runtime state under `~/.lumpcode/workers/<projectName>/`:

- **Supervisor**: long-lived watchdog that runs no user code and makes no network calls. It keeps the orchestrator alive (restarting it with backoff if it crashes), relaunches dead followup hosts, and periodically cleans up dead leftovers, stale worktrees, and old logs according to `logRetention`.
- **Orchestrator**: long-lived scheduler made of three loops:
  - **Tick** (`orchestrator:tick`): polls the git remote about every 30 seconds (`git ls-remote`), reads committed [group](../config/groups.md) files directly from git (without checking out code), and enqueues due turns when a group's cron fires.
  - **Planner** (`orchestrator:planner`): claims due turns, reads each lump on its discovery branch in a short-lived **branch discovery** child process, reserves the next free contexts, and enqueues runs.
  - **Dispatcher** (`orchestrator:dispatcher`): starts queued runs up to `maxParallelRun` by spawning one executor per run.
- **Executor**: short-lived process for one run. It creates the execution worktree, copies `envFiles`, runs `refreshCommand`, revalidates the reserved contexts against remote git, runs `prepare`, `workflow`, and `finish`, commits and pushes the branch, and removes the worktree (unless handing it over to a followup).
- **Followup host**: one detached process per active [`followup`](../author/followups.md). It stays alive across `lumpcode stop` and `lumpcode restart` until the branch is merged or deleted, or closed with `lumpcode followup-close`.

## Queues and `LumpExecution`

The worker coordinates through two file-based queues under `~/.lumpcode/workers/<projectName>/queues/`:

- **Due queue (`DueItem`)**: each time a group fires, the tick writes one due item per lump turn (expanded and interleaved according to `weights`) into `queues/due/`. The planner claims due items oldest first and either turns each into a run or completes it as `nothingToDo`.
- **Execution queue (`LumpExecution`)**: each planned run is one `LumpExecution` record in `queues/execution/`. It names one lump, one discovery branch, and the contexts reserved for that run so no other run (including a manual `lumpcode run` on the same worker clone) picks the same context. The dispatcher moves queued `LumpExecution`s to running by spawning an executor.

A manual `lumpcode run` on a dedicated clone shares the same planning and context-reservation logic as the planner, runs its executor in-process in the terminal, and does not count toward `maxParallelRun`.

## Worktrees and locks

A dedicated clone separates reading lumps from executing them ([The worker's worktrees](../start/run.md#the-workers-worktrees)):

- **Discovery worktree slots**: a pool of checkouts capped by `maxDiscoveryWorktrees`. Slot `0` is the clone's main checkout; slots `1+` live under `.lumpcode/discovery/<index>/`. Branch discovery children lock a slot, move it to the discovery branch's latest commit, run `envFiles` and `refreshCommand`, and load the lump config.
- **Execution worktrees**: one per active run under `.lumpcode/worktrees/<work branch>/`, locked for the lifetime of the run (and handed over to the followup host when the lump defines `followup`).

Locks on worktrees, context reservation, and the shared git database are tied to process identities. If a process dies or is killed with `--force`, the next supervisor cleanup or recovery pass detects the dead owner, kills leftover child process groups, frees the reserved contexts, and removes stale locks and worktrees.

## Worker logs and JSON output

Each line in `lumpcode worker-log` carries the internal process name in brackets:

- `supervisor`
- `orchestrator:tick`, `orchestrator:planner`, `orchestrator:dispatcher`, `orchestrator:health`
- `executor <id>`
- `followup <id>`

Filter with `lumpcode worker-log --process <name>` (`orchestrator` matches all its lines, `executor` matches every run, `followup` matches every followup) or `--execution <id>` to follow one `LumpExecution` or due item id.

Machine-readable `--json` outputs (such as `worker-status --json`, `transcript --list --json`, and `cancel --json`) also use these internal field names (`processes.supervisor`, `processes.orchestrator`, `dueQueue`, `executionQueue`, `lumpExecutionId`, `runLumpExecutions`, `discoveryWorktreeSlots`).
