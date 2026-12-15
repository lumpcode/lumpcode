# Requirements: File queues and locks

| Field | Value |
| --- | --- |
| **Backlog** | `queue-and-locks` · priority **20** · sub-ticket of `orchestration-rearch` |
| **Status** | Implemented in PR #516 under the names of that time; `independent-run` renames them (`QueueOwner` → `ProcessOwner`, `locks/planner/` → `locks/contextReservation/`, `locks/discovery/<slot>/` → `locks/discoveryWorktreeSlots/<index>/`, queue `discovery` → `due`, lock content without `lumpRunId`) |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (CLI utils only; no command changes) |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Every later ticket needs two primitives that do not exist yet: a crash-safe job queue on disk, and locks for long-lived processes, the planner and discovery worktree slots. Today daemons use `wx` pid files whose takeover can race; `workspaceFileLock` already has the right protocol.

## Goals

1. `FileQueue<T, R>` (parent decision [2](../../requirements.md#d2), `types.md` "Queues"): `enqueue`, `enqueueClaimed`, `claim`, `requeue`, `update` (owner only, whole-file rewrite), `complete`, `cancelQueued`, `list`, `watch`, `recoverOrphans`, with the crash-safe write orders in `types.md` (requeue writes `queued/` before unlinking `running/`; complete writes `done/` first; cancel renames `queued/` → `done/` first).
2. File names: `queued/<id>.json`, `running/<id>.<pid>.<startId>.json` (owner in the name, one atomic rename), `done/<id>.json`; ids and start ids in `[A-Za-z0-9_-]`; names split on their last two dots.
3. `recoverOrphans(policy)` passes each orphan and its owner to `policy`; concurrent recoverers (orchestrator, `lumpcode run`, `start`) tolerate ENOENT and a `done/` file that already exists (parent decision [10](../../requirements.md#d10)).
4. Discovery-slot locks `locks/discovery/<slot>/` (parent [5a](../../requirements.md#d5a), `types.md` "Discovery-worktree lock"): one more spec of today's exclusive `workspaceFileLock`, one per pool slot, no new mode.
5. Process locks `locks/<process>/` (`supervisor`, `orchestrator`) and the planner lock `locks/planner/`, as specs of the same module. A second copy of a process exits only after the module's fail-mode re-checks still show another live file (parent [1a](../../requirements.md#d1a)).

## Non-goals

- Any consumer of the queues (orchestrator, executor, `run`): later tickets.
- Timeout-based recovery: there is none (parent decision [2](../../requirements.md#d2)).

## Technical approach

- New CLI util `fileQueue` (`packages/apps/cli/src/utils/fileQueue/`), generic over the item and result types; temp file then rename for every write; `watch` = `fs.watch` plus a periodic re-read.
- Add the new lock folders as specs of `utils/workspaceFileLock`; its behavior and existing specs (`gitCommonDirLock`, `workspacePathLock`) stay unchanged.
- Liveness everywhere = pid alive and same start id (`readProcessStartId`), as today.

## Testing strategy

Unit tests with real temp folders: each crash window (kill between the two writes of requeue, complete, cancel) leaves a state that `recoverOrphans` resolves; two concurrent `claim` calls, one wins; two recoverers on the same orphan; a dead holder's file deleted by the next contender; two process-lock contenders started together.

## Acceptance criteria

- No state reachable by killing a process between any two file operations loses a job or runs one twice (tests cover each window).
- Existing users of `workspaceFileLock` pass their tests unchanged.
