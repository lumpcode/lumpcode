# Requirements: Session sweep

| Field | Value |
| --- | --- |
| **Backlog** | `session-sweep` · priority **29** · ticket 3 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `named-sessions` |
| **Packages** | `@lumpcode/cli` (`sweepSessions`, the orchestrator tick, the `run` command) |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D9 to D13) and [`../../types.md`](../../types.md) (`sweepSessions`, `SweepReason`) stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

`named-sessions` deletes sessions when their workflow settles and when they are replaced or deleted by hand. What it cannot catch: a workflow whose process was killed, a kept session nobody uses any more, a kept session whose context is merged.

## Goals

1. **`sweepSessions({ projectRoot, globalConfigFolderPath, projectName, logger, now? })`** takes, under the registry lock, every record that matches one reason, then calls `deleteSessionData` outside the lock:
   - `ownerDead`: not kept, and `isOwnerProcessLive(owner)` is false.
   - `idle`: kept, and `now - lastUsedAt` is more than `keep.maxIdleDays` days.
   - `contextFinished`: kept, and the context's status is `finished`: `getContextStatuses` grouped by `(lump, baseBranch)`, on the local remote-tracking refs, no fetch. A status read that fails skips that group (logged) and never deletes on doubt.
   The liveness and status checks happen before the lock is taken; under the lock, the sweep takes only records still matching by `id` and unchanged `lastUsedAt` (a record touched in between stays).
2. **One log line per deleted session**: `Session deleted (<reason>): <lump> / <context> / <name or anonymous> (<command> <sessionId>)`, plus `deleteSessionData`'s warning when data is left (D13).
3. **Never throws**: any failure is logged and the caller goes on.
4. **Callers**: `runOrchestratorTick`, once per tick after the ref refresh (whether or not anything else is due); the `run` command, before planning, injectable (`Injections.sweepSessions`) for tests. No throttle (D12).

## Non-goals

A sweep in `lump-plan`, `lump-status` or other read-only commands; deleting kept sessions on followup close (the `followup` group).

## Testing strategy

Integration with a fake global folder and a real repo with a bare remote in `os.tmpdir()`: a spawned child process that is killed (dead owner) and the test process (live owner); `now` injected for idle; a `LUMP: <lump> - <context>` marker merged on `origin/<baseBranch>` for finished, and one only on the work branch for not finished; a fake command module whose `deleteSession` throws. Cases listed in `expect.yml`.

## Acceptance criteria

- A non-kept record of a dead process is deleted; of a live one is not.
- A kept record idle past `maxIdleDays` is deleted; one inside it is not.
- A kept record whose context is `finished` is deleted; `branchPushed` is not.
- A failed data deletion still removes the record and logs one warning.
- The tick and `run` each call the sweep once; a throwing sweep does not stop them.
