# Worker

What each worker entity is. Terms, fields and paths: `.lumpcode/lumps/backlog/backlogItems/completed/orchestration-rearch/requirements.md` (Vocabulary, Process map) and `types.md` beside it, which wins on names. Code paths below are under `packages/apps/cli/src/`.

- **Worker**: one project's fixed set of processes on one dedicated clone (`local.json` `mode: dedicated`): the supervisor, the orchestrator and the executors it starts. State in `~/.lumpcode/workers/<project>/` (`utils/workerPaths`; `state.json` is `utils/workerState`). User-facing word for the machine and its processes. Launched by `utils/startWorker`.
- **Supervisor** (`utils/runWorkerSupervisor`): long-lived, tiny, no user code, no network. Keeps the orchestrator alive and cleans dead processes' leftovers (`utils/cleanupWorkerLeftovers`).
- **Orchestrator** (`utils/runOrchestrator`, launched by `utils/launchOrchestrator`): long-lived, one per project, three loops; its state is `OrchestratorStatus` (`utils/orchestratorStatus`).
  - **Tick** (`utils/orchestratorTick`): every 30 s, `ls-remote`, groups and lump names read with `git show` / `ls-tree`, due groups to the due queue. No user code.
  - **Planner** (`utils/orchestratorPlanner`): turns due items into LumpExecutions; the only code that reserves contexts (shared with `lumpcode run`, `utils/planIndependentLumpExecution`).
  - **Dispatcher** (`utils/orchestratorDispatcher`): starts one executor per queued LumpExecution while the worker's running ones are below `maxParallelRun`.
- **Executor** (`utils/runExecutor`): short-lived, one process per LumpExecution, in its execution worktree; revalidates, runs the workflow, pushes.
- **Branch discovery child** (`utils/spawnBranchDiscovery`, body `utils/discoverBranch`): a child of the planner or of `lumpcode run` that takes a discovery worktree slot, brings it to one branch's latest sha, loads the lumps there and returns their lines. Also serves `lump-plan`, `lump-status` and `context-status` in dedicated mode.
- **Internal entry** (`utils/internalEntry`): every worker process is the CLI bundle re-run with `LUMPCODE_INTERNAL_ENTRY=<executor|branch-discovery|orchestrator|supervisor>`, never a command.
- **Group** (`utils/groupConfig`, `utils/readGroupConfigs`; `GroupConfig` in `types/GroupConfig.ts`, schema `schemas/groupConfig.schema.json`): `.lumpcode/groups/<id>.{json,yml,yaml}`, a config, not a process: lumps (`include` / `exclude`), `weights`, `cron`, `discoveryBranch`, `disabled`. Groups replace 0.11 daemons (decided 2026-12-13). A group is committed JSON or YAML, not TypeScript, because it is scheduling data the tick reads with `git show`, without a refresh: a deliberate exception to TypeScript first, not a JSON feature to remove; TypeScript groups may come later.
- **Cycle**: what one group fire writes, one due item per lump × weight, interleaved (`utils/orchestratorPlanner/weightedCycle.ts`). **Due item** (`DueItem` in `types/DueItem.ts`): one lump's turn in a cycle, in `queues/due/`; not work yet. Cron state per group: `utils/groupCronState`.
- **LumpExecution** (`types/LumpExecution.ts`): one lump, one discovery branch, the names of the contexts reserved for it; one file in `queues/execution/`. Both queues are `utils/fileQueue` (`utils/executionQueue` for the execution one).
- **Line** (`DiscoveredLine` in `types/BranchDiscovery.ts`): one lump on one discovery branch as branch discovery read it, the unit the planner ranks.
- **Discovery worktree pool and slot** (`utils/ensureDiscoveryWorktreeLatest`): `maxDiscoveryWorktrees` slots; slot 0 is the main worktree, slots 1 and up are `.lumpcode/discovery/<index>/`. Each holds one discovery branch at its latest sha.
- **Execution worktree** (`utils/executionWorktree`, claimed through `utils/claimExecutionWorktreePath`): `.lumpcode/worktrees/<work branch>/`, one per LumpExecution, removed after the push.
- **Transcript** (`utils/lumpTranscriptFilePath`): one per LumpExecution, `.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<lumpExecutionId>.*` in the main worktree, read with `lumpcode transcript --execution`.
- **Dashboard** (`packages/apps/dashboard`, `lumpcode dashboard`): the `worker-status` view (`utils/readWorkerStatus`) as a read-only page.

Vocabulary: "worker" is the machine and its processes. "Daemon" names only the 0.11 scheduler and its migration (`utils/legacyDaemonConfigWarning`, `utils/legacyDaemonProcesses`). Supervisor, orchestrator and executor are internal processes, never commands. Rules: `domain/worker.md`.
