# Queue Zod schemas (Noted, 2026-12-24)

Follow-up from introducing `lumpExecutionSchema` (`packages/apps/cli/src/types/LumpExecution.ts`) and `parseLumpExecution` (`packages/apps/cli/src/utils/executionQueue/main.ts`).

## Problem

- `createFileQueue` (`packages/apps/cli/src/utils/fileQueue/main.ts`) currently reads JSON files with `JSON.parse(...) as V` (`readJson`) and silently ignores `SyntaxError` without validating the parsed object shape.
- Only `LumpExecution` is currently validated at the IO boundary (via `parseLumpExecution` inside `runExecutor`), while the rest of the execution queue types and the entire due queue rely on unchecked type casts.

## What should be updated

### 1. Shared queue boundary (`FileQueue`)
- `packages/apps/cli/src/utils/fileQueue/main.ts`:
  - Accept a Zod schema (or parser) in `createFileQueue` so every `readJson` / `list` / `recoverOrphans` call validates entries uniformly at the IO boundary.
  - Decide how invalid queue files are handled on read (e.g. skip + log, surface error on claim/read, or move to `done/` as `failed` so they do not hold reservations forever).

### 2. Execution queue schemas (`packages/apps/cli/src/types/LumpExecution.ts` & `packages/apps/cli/src/utils/executionQueue/main.ts`)
- Already done: `lumpExecutionSchema` -> `export type LumpExecution = z.infer<typeof lumpExecutionSchema>` (reusing `validateContexts` from `@lumpcode/core`).
- Still needed as single-source-of-truth Zod schemas:
  - `lumpExecutionResultSchema` -> `LumpExecutionResult`
  - `executorLeftoversSchema` -> `ExecutorLeftovers`
  - `lumpExecutionFileSchema` -> `LumpExecutionFile`
  - `worktreeLockReasonSchema` -> `WorktreeLockReason` (JSON stored in `git worktree lock --reason`)
- Wire the schema into `openExecutionQueue` and simplify/remove the standalone `parseLumpExecution` call in `runExecutor` once `FileQueue` owns IO validation.

### 3. Due queue schemas (`packages/apps/cli/src/types/DueItem.ts` & `packages/apps/cli/src/utils/orchestratorTick/main.ts`)
- Add single-source-of-truth Zod schemas:
  - `dueItemSchema` -> `DueItem`
  - `dueItemResultSchema` -> `DueItemResult`
  - `dueItemFileSchema` -> `DueItemFile`
- Wire `dueItemFileSchema` into `openDueQueue`.

### 4. Adjacent worker JSON IO (open scope decision for requirements)
Other files under `~/.lumpcode/workers/<project>/` (`packages/apps/cli/src/utils/workerPaths/main.ts`) also parse JSON from disk without Zod schemas. Decide during requirements whether to include them or keep this ticket strictly to `FileQueue` queues:
- `WorkerState` (`state.json`, `packages/apps/cli/src/utils/workerState/main.ts` — currently hand-written `isWorkerState`)
- `groups/<id>.cron.json` (`groupCronStatePath`)
- `OrchestratorStatus` (`status/orchestrator.json`, `packages/apps/cli/src/utils/orchestratorStatus/`)
- `FollowupRecord` (`followups/<id>.json`, `packages/apps/cli/src/utils/followupRegistry/`)
- `SessionRegistryFile` (`sessions.json`, `packages/apps/cli/src/utils/sessionRegistry/`)
