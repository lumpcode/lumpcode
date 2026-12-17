# Requirements: The executor

| Field | Value |
| --- | --- |
| **Backlog** | `executor` · priority **20** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `queue-and-locks`, `ref-refresh` |
| **Packages** | `@lumpcode/cli`; `@lumpcode/core` only if `makeBranchFn` inputs need it |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Today the daemon runs lumps inside its own process, in a dedicated clone or a per-branch workspace. The worker needs one short-lived process per LumpExecution that owns its work from claim to push, so a dead process never leaves a live pusher behind.

## Goals

Implement parent decisions [1b](../../requirements.md#d1b) (the executor entry), [5b](../../requirements.md#d5b) to [5d](../../requirements.md#d5d), [5g](../../requirements.md#d5g) and [6a](../../requirements.md#d6a):

0. **Internal entry** (decision [1b](../../requirements.md#d1b)): util `internalEntry` (`runInternalEntry`, `spawnInternalEntry`, `LUMPCODE_INTERNAL_ENTRY` checked in `main.ts` before Commander, with the comment saying why), first entry `executor`; later tickets add `branch-discovery`, `orchestrator`, `supervisor`. No CLI command.
1. **Claim**: the executor is started with a LumpExecution id and claims its own `queued/` file (`FileQueue.claim`); a failed claim exits at once.
2. **Step 1**: ref refresh ([5f](../../requirements.md#d5f)), then `claimExecutionWorktreePath(path)` **with no lock held**, then under the git lock only `git worktree add --detach --lock --reason '{"pid","startId","lumpExecutionId"}' .lumpcode/worktrees/lump/<lump>/<branchSuffix>/ <latest discovery sha>` in one call. Busy path or a failed `add`: LumpExecution `failed` ("worktree busy"), contexts stay `toDo`.
3. **Steps 2 to 4**: copy `envFiles` ([5c](../../requirements.md#d5c): patterns matched against `git ls-files -o -i --exclude-standard --directory`, ignored directories skipped, full paths copied as written; the same copy serves pool moves), `refreshCommand`, load the config and call the context sourcing in the executor itself (today's config: `getContextListFn`, `contextMatchFn`, path templates, `contextListJson`, through one CLI util; trigger from the LumpExecution, a new `trigger: 'cron' | 'run'` field of `GetContextListFnInput` (core) and of the `ContextMatchFn` input, also passed by branch discovery), validate each reserved context (still exists, still `toDo`, dependencies finished), take current variables; none left: `nothingToDo`.
4. **Step 5**: `git switch -C lump/<lump>/<branchSuffix> origin/<baseBranch>` under the git lock; always a second `refreshCommand`.
5. **Step 6**: workflow on exactly the validated contexts; push under the git lock; unlock and remove the worktree, and delete its local `lump/…` branch, **before** `complete` on every exit path (success, failure, cancel, clean stop).
6. **Branch**: `branchSuffix` from the LumpExecution; `makeBranchFn` returns `lump/<lump>/<branchSuffix>` and ignores the context list; the multi-context hash goes.
7. **Leftovers**: `ExecutorLeftovers` (`types.md`) kept in memory and written whole into the executor's own `running/` file (`FileQueue.update`, one in-process queue); agent and `shell` calls in their own process groups or systemd scopes; the executor's own group is never killed.
8. **`killExecutionLeftovers`** (replaces `killDaemonLeftovers`): kills listed calls whose start id matches; removes the worktree only if its lock reason still names the dead LumpExecution (checked under the git lock); changes no queue file; never called with the git lock held; tolerates another caller having done part of it.
9. **`claimExecutionWorktreePath`**: free, busy (live owner), or dead owner / unlocked leftover cleaned through `killExecutionLeftovers`; the only way to get an execution worktree path.
10. **Logs**: operational lines to `worker.log` with the prefix `executor <lumpExecutionId>` whatever `writeTranscripts`; the transcript (agent output) at `<main worktree>/.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<lumpExecutionId>.*` unless `writeTranscripts: false`.
11. Today's `runLump` lifecycle (`setupFn`, `postSetupWorkspace*`, `teardownFn`) runs in the execution worktree, after steps 2 and 3; `PostSetupWorkspaceFnInput.workspaceStrategy` stays, always `'worktree'`, until `lean-api` removes it. `postTeardownWorkspace*` hooks run in the executor before the worktree is removed; `keepHistory` writes to the main worktree.

## Non-goals

- Starting executors (orchestrator's dispatcher) and planning (`independent-run`, `orchestrator`).

## What it removes

`killDaemonLeftovers`, `readDaemonMeta` (executor side), `workspaceStrategy` and its branches in `makeLumpWorkspaceFns`, `runLumpFromJsConfig`, `runLumpFromLumpName`, `planLumpFromJsConfig`; `contextListBranchSuffix`; their unit tests. A util still used by shared mode stays (check first).

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

Integration tests with real repos and a mock agent: full run to push; validation drops a finished context; a dead owner's leftover at the path is cleaned and taken over; a live owner gives "worktree busy"; `killExecutionLeftovers` never removes a worktree whose lock names another LumpExecution; kill -9 of the executor leaves agent groups that `killExecutionLeftovers` kills; worktree and local `lump/…` branch removed before the queue file is completed; a new worktree gets the main worktree's `.env` files (`**/.env`) and none from `node_modules`, `.lumpcode/worktrees` or `.lumpcode/discovery`; a full path inside an ignored directory is copied.

## Acceptance criteria

- No path where the executor dies leaves a live process able to push for its LumpExecution.
- An execution worktree is always created locked, at `.lumpcode/worktrees/<branch>/`.
- `killExecutionLeftovers` and `claimExecutionWorktreePath` are the only cleanup paths, shared by every caller.
- An executor that exits normally leaves no local `lump/…` branch.
- `envFiles` never copies a file from another worktree.
