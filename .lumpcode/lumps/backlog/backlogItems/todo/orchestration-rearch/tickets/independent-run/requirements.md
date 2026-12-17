# Requirements: `lumpcode run` independent of the worker

| Field | Value |
| --- | --- |
| **Backlog** | `independent-run` · priority **20** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `executor` |
| **Packages** | `@lumpcode/core` (`getCodeBasePaths`); `@lumpcode/cli` (`commands/run`, `lump-plan`, `lump-status`, `context-status`, planner module) |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Today `run` has a dedicated-mode path and a lock `fail` / `wait` split. After this ticket `run` uses the same planner and executor code as the worker, whether a worker runs or not, and reserves through queue files so it never runs a context the worker runs.

## Goals

Implement parent decision [7](../../requirements.md#d7):

1. Without the context reservation lock: ref refresh ([5f](../../requirements.md#d5f)), branch discovery in a child process that takes a discovery worktree slot's lock through `ensureDiscoveryWorktreeLatest`, moves it if behind, then reads (parent [5](../../requirements.md#d5) and [5a](../../requirements.md#d5a): this ticket builds that module, with the main worktree as slot 0 and `maxDiscoveryWorktrees`, and the branch discovery child; the orchestrator reuses both). Worker processes read `project.json` with `git show origin/<primary>` ([5](../../requirements.md#d5)); this ticket adds that loader. Since slot 0 is in the pool, this ticket also does: `getCodeBasePaths` moves to `git ls-files -co --exclude-standard` (every nested `.gitignore`, `.git/info/exclude`); the pool writes `/.lumpcode/discovery/` and `/.lumpcode/worktrees/` to `.git/info/exclude`; the scaffolded `.lumpcode/.gitignore` gains `/discovery/` (decision [5](../../requirements.md#d5)).
2. Under the context reservation lock only: orphan recovery (decision [10](../../requirements.md#d10)), exclusion of reserved contexts (every `queued/` and `running/` file, after orphan recovery), `maximumNumberOfConcurrentBranches` counted as decision [4](../../requirements.md#d4) (reached: exit with an error naming the cap and the open branches), `branchSuffix`, `enqueueClaimed` straight into `running/` under its own pid.
3. Release the lock, execute the LumpExecution as an executor (trigger `'run'`), operational lines in the terminal, transcript live.
4. At most one LumpExecution: the line of `--discoveryBranch`, else the best line (decision [12](../../requirements.md#d12)); at most `numberOfContextsPerBranch` contexts, or the one `--contextName`. Not counted in `maxParallelRun`.
5. Abort (Ctrl-C, SIGTERM, SIGHUP) cancels its LumpExecution as `cancel` would; a context reserved by a LumpExecution left queued after `stop` is skipped and `run` names `lumpcode cancel`.
6. At start, clean leftovers of dead `run`s (`killExecutionLeftovers`).
7. No user code in the `run` process: drop today's in-process config preload; its warnings come from the branch discovery child.
8. In dedicated mode, `lump-plan`, `lump-status` and `context-status` load the lump through the same branch discovery child on a discovery worktree slot at its discovery branch, never from the main worktree's disk; shared mode reads the current tree as today.

## Non-goals

- New options (`keep/run-parameters`). Shared mode stays as today.

## What it removes

The dedicated-mode paths of `run`, the lock `fail` / `wait` split, and their tests; `run-scenarios` E2E updated.

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

E2E: `run` on a repo with no worker pushes one branch; two `run` of the same lump at once never run the same context; the cap reached exits non-zero; Ctrl-C cancels and removes the worktree; a slot is reused for a second branch; core unit tests for `getCodeBasePaths` (nested `.gitignore` files and `.git/info/exclude` honored, `.git` and nested worktrees never entered, the same list from slot 0 and slot 1 with execution worktrees present); on a worker, `lump-plan`, `lump-status` and `context-status` show the lump's discovery branch while slot 0 holds another branch; a lump config that throws at load fails the branch discovery child and `run` exits with a clear error.

## Acceptance criteria

- `run` never writes a due item.
- Two concurrent `run`s, or a `run` and a later worker, never run the same context twice.
- The context reservation lock is never held during a fetch, a move or branch discovery.
- The `run` process never loads user code.
- In dedicated mode, no inspection command reads the main worktree's tree.
