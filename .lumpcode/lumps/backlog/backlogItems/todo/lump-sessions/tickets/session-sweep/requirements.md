# Requirements: Session sweep

| Field | Value |
| --- | --- |
| **Backlog** | `session-sweep` · priority **29** · ticket 3 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `named-sessions` |
| **Packages** | `@lumpcode/cli` (`deleteSessionData`, `sweepSessions`, the `session-deletion` internal entry, the orchestrator tick, the `run` command) |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D7 to D14) and [`../../types.md`](../../types.md) ("CLI: deletion", "CLI: the sweep") stay canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

`named-sessions` deletes sessions inside the process that owns them: at scope end, on replace, on `delete()`. What it cannot catch: a process that was killed (its ephemeral sessions), a context session nobody uses any more, a context session whose context is merged. Deleting those runs outside their process, so it must load command modules without running user code in the worker's long-lived processes.

## Goals

1. **`deleteSessionData({ records, loadCommandModule, logger })`** (`utils/deleteSessionData`): per record, load its module and call `deleteSession({ sessionId, workspacePath: record.cwd })`. A module that cannot be loaded, has no `deleteSession`, or throws: one `logger.warn` naming lump, context, name (or `anonymous`), command, `sessionId` and "agent data left". Never throws. `createCliAgent`'s private helper from `named-sessions`, if any, is replaced by this util.
2. **`loadSessionCommandModule`** (D13), only for records with `loadable: true` (else `undefined`):
   - a built-in preset tag: the installed presets of this CLI version (`ensurePresetCommandsInstalled` has run; the same resolution as `getCommandPath`);
   - a global command (`~/.lumpcode/commands/<name>`): there;
   - a project command (`.lumpcode/commands/<name>`): from a discovery worktree slot moved to the latest `origin/<primaryBranch>`, taken with `acquireDiscoveryWorktreeSlotLock` and moved with `ensureDiscoveryWorktreeLatest`, as branch discovery does; the slot is released when the child has deleted every record of that command. Shared mode (no slots): the current checkout's `.lumpcode/commands/`.
   - Resolution order is `getCommandPath`'s (project, then global, then preset). A command missing on the primary branch: `undefined` (data left, logged).
3. **The `session-deletion` internal entry** (`InternalEntryName`), input `{ records, projectRoot, globalConfigFolderPath, projectName }`: runs `deleteSessionData` with `loadSessionCommandModule` and exits. Its log lines go to `worker.log` like the other entries. `spawnSessionDeletion` starts it detached and returns at once; no output is read.
4. **`sweepSessions`** (D12):
   - Reads the registry; for `'context'` records, reads `getContextStatuses` grouped by `(lump, baseBranch)` on the local remote-tracking refs (no fetch); a failed read skips that group (logged), never deletes on doubt. Owner liveness with `isOwnerProcessLive`.
   - Under the registry lock, `take`s every record that is: `'ephemeral'` with a dead owner (`ownerDead`); `'context'` with `now - lastUsedAt` above `maxIdleDays` days (`idle`); `'context'` whose context is `finished` (`contextFinished`). Matching is redone under the lock on the fresh records, with the liveness and status results computed before it.
   - One log line per taken record: `Session deleted (<reason>): <lump> / <context> / <name or anonymous> (<command> <sessionId>)`.
   - Spawns the deletion child with the taken records (none: no child) and returns. Never waits for it, never loads a command module, never throws (failures logged). A registry that is not writable (newer version): no sweep.
5. **Callers**: `runOrchestratorTick`, once per tick after the ref refresh, whatever else is due; the `run` command, before planning, in the dedicated and the shared path, injectable (`Injections.sweepSessions`) for tests. No throttle.

## Non-goals

A sweep in `lump-plan`, `lump-status` or other read-only commands; deleting context sessions on followup close (`followup`); the commands (`session-commands`).

## Testing strategy

Integration with a fake global folder and a real repo with a bare remote in `os.tmpdir()`: a spawned child process that is killed (dead owner) and the test process (live owner); `now` injected for idle; a `LUMP: <lump> - <context>` marker merged on `origin/<baseBranch>` for finished, and one only on the work branch for not finished. `deleteSessionData` with fake modules (no `deleteSession`, a throwing one). The deletion child end to end through the internal entry with a project command committed on the primary branch and a different version on another branch (the primary version is the one called). The cases are listed in `expect.yml`.

## Acceptance criteria

- An ephemeral record of a dead process is taken; of a live one is not. A `'context'` record idle past `maxIdleDays` is taken; inside it is not. A `'context'` record whose context is `finished` is taken; `branchPushed` is not.
- The sweep returns without waiting for the child, and the tick and `run` load no command module.
- The child deletes the agent data of each record it gets; a failure logs one warning and the record is already gone.
- A project command is loaded from the primary branch's latest commit.
- The tick and `run` each call the sweep once; a throwing sweep does not stop them.
