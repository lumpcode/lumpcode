# Worker

Dedicated-mode background runner (`local.json` `mode: dedicated`), state in `~/.lumpcode/workers/<project>/` (`packages/apps/cli/src/utils/workerPaths/main.ts`). Diagram: `domain/worker.excalidraw`. Paths below are under `packages/apps/cli/src/`.

- **Worker**: one project's processes on a dedicated clone (`utils/startWorker`), containing the supervisor, orchestrator, and executors. ("Daemon" refers only to the deprecated 0.11 scheduler.)
- **Supervisor** (`utils/runWorkerSupervisor`): long-lived, no user code, no network; keeps the orchestrator alive and cleans dead leftovers.
- **Orchestrator** (`utils/runOrchestrator`): long-lived, three loops:
  - **Tick** (`utils/orchestratorTick`): every 30 s, `ls-remote`, reads groups/lumps via `git show`/`ls-tree`, enqueues due items. No user code.
  - **Planner** (`utils/orchestratorPlanner`): converts due items into `LumpExecution`s; shares reservation logic (`utils/planIndependentLumpExecution`) with `lumpcode run`.
  - **Dispatcher** (`utils/orchestratorDispatcher`): spawns one executor per queued `LumpExecution` up to `maxParallelRun`.
- **Executor** (`utils/runExecutor`): short-lived process per `LumpExecution` in its execution worktree; revalidates, runs `workflow`, pushes.
- **Branch discovery child** (`utils/spawnBranchDiscovery`, `utils/discoverBranch`): updates a discovery slot and loads lumps for planning or inspection (`lump-plan`, `lump-status`, `context-status`).
- **Followup host** (`utils/followupHost`, internal entry `followup-host`): one detached process per followup, registered at `~/.lumpcode/workers/<project>/followups/<id>.json` (`utils/followupRegistry`); id = the run's LumpExecution id. Rules: `domain/followup.md`.
- **Session deletion child** (`utils/deleteSessionData`): detached child spawned by session sweeps; deletes agent session files outside the registry lock.
- **Internal entry** (`utils/internalEntry`): worker processes re-invoke the CLI bundle with `LUMPCODE_INTERNAL_ENTRY` (never user-facing commands).
- **Group** (`types/GroupConfig.ts`, `schemas/groupConfig.schema.json`): `.lumpcode/groups/<id>.{json,yml,yaml}` scheduling config (lumps `include`/`exclude`, `weights`, `cron`, `discoveryBranch`, `disabled`). Committed JSON/YAML so the tick reads it with `git show`.
- **Cycle & Due item** (`types/DueItem.ts`): one group fire writes one due item per `lump × weight` (interleaved) into `queues/due/`.
- **LumpExecution** (`types/LumpExecution.ts`): one queued/running run (`queues/execution/`) naming one lump, one discovery branch, and reserved context names.
- **Line** (`DiscoveredLine` in `types/BranchDiscovery.ts`): one lump on one discovery branch as read by branch discovery.
- **Worktrees**: discovery pool slots (`0` = main worktree, `1+` = `.lumpcode/discovery/<index>/`) vs per-run execution worktree (`.lumpcode/worktrees/<work branch>/`, removed after push, or handed over to the run's followup until it closes).
- **Session registry** (`utils/sessionRegistry`): `~/.lumpcode/workers/<project>/sessions.json` tracks created agent sessions for cleanup (never context status).
- **Transcript & Dashboard**: transcripts live at `.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<lumpExecutionId>.log` (`utils/lumpTranscriptFilePath`); `lumpcode dashboard` (`packages/apps/dashboard`) serves a read-only `worker-status` UI.

Rules: `domain/worker.md`.
