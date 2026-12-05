# How a run works

What happens when you type `lumpcode run`, how a worker differs, and how Lumpcode remembers what is done without a database. This page is the canonical reference for branches, workspaces, and locks.

## One run, step by step

`lumpcode run myLump` does the same thing on every machine, except where the mode says otherwise:

1. **Prepare** (worker only). Fetch, switch, and hard-reset the clone to the remote branch.
2. **Load** the lump config. A `disabled` lump stops here with exit code 0.
3. **Pick work.** Build the context list, ask git which contexts are still `toDo`, skip those waiting on a dependency, sort by `priority`, take the next batch (one context unless `numberOfContextsPerBranch` says more). `lumpcode run myLump --contextName <name>` runs that context instead: it still has to be `toDo` with its dependencies `finished`, and priority does not move it behind another context.
4. **Branch** (worker only). Cut `lump/myLump/<context>` from the base branch, in place or in a worktree.
5. **Run the workflow** for each context, one after the other: your prompts, your agent, your checks.
6. **Commit** (worker only) each context with `LUMP: myLump - <context>`, then **push** the branch.
   A lump with `skipCommitAndPush: true` still cuts the local `lump/…` workspace and runs the workflow.
   It does not commit and does not push. The next dedicated setup deletes that local branch and recreates it from `origin/<base>`.
   Anything that must survive has to be done by the workflow.

On a laptop (`shared`), steps 1, 4, and 6 are skipped. The agent edits your current branch. At the end a terminal prompt offers `c` to commit with markers (no push) or `e` to leave the tree as is.

> [!TIP]
> `lumpcode lump-plan myLump --contexts` does steps 2 and 3 and prints `run: workflow` and the contexts, without calling the agent or touching git.

## When a context is not pushed

The workflow's return value decides what happens to its context ([Write a workflow](../author/workflows.md#decide-what-happens-to-the-branch)):

| The workflow | That context | The other contexts of the branch |
| --- | --- | --- |
| returns nothing, `{}`, or `succeeded: true` | Committed. | The next one runs. The branch is pushed at the end. |
| returns `succeeded: false` | Committed and pushed, marked as failing. `openPrPostTeardown` opens its PR as a draft. | The next one runs. |
| returns `push: false` | No commit. Stays `toDo`. | The ones after it do not run, and the branch is **not pushed**, so the ones already committed on it stay `toDo` too. |
| throws, or runs past `timeoutMillis` | Same as `push: false`, with the error as the message. | Same as `push: false`. |

With the default of one context per branch, `push: false` simply means no branch this time; the context runs again on the next pass. With `numberOfContextsPerBranch` above one, one held-back context holds back the whole batch. On a worker, the next run recreates the branch from the base, so nothing half-done is left behind. On a laptop the edits stay in your working tree.

A steps lump (deprecated) behaves like `push: false` when a step fails.

## Where "done" lives

There is no Lumpcode database. A context is finished when its marker commit is on `origin/<baseBranch>`.

```text status
toDo ──run + push──► branchPushed ──you merge──► finished
```

`.lumpcode/lumps/<lumpName>/contextStatusRecord.json` is only a cache, refreshed after each run and by `lumpcode lump-status`.

The marker is always:

```text commit
LUMP: <lumpName> - <contextName>
```

Lumpcode looks for it anywhere in the full commit message (`foo` does not match `foo-bar`). Keep it when you squash. If it is gone, run `lumpcode context-status <lumpName> <contextName> --setToFinished`.

## `run` or `start`

| You want | Command |
| --- | --- |
| One lump, one batch, then your shell back | `lumpcode run <lumpName>` |
| Every lump, on a schedule, unattended | `lumpcode start` on a [worker](worker.md) |

`start` runs every five minutes by default (`--cronSetup` to change). Each pass finds every lump on the branch it tracks, so a merged lump is picked up without a restart. Filter with `--include` / `--exclude`. Manage it with `daemon-status`, `daemon-log`, `stop`, `restart`, and see it with [`dashboard` and `transcript`](observe.md).

## Checkout or worktree

`workspaceStrategy` in `local.json` decides where a worker's agent runs:

- **`checkout`** (default): the clone itself switches to the lump branch, then back. One lump at a time.
- **`worktree`**: each run gets a linked git worktree at `.lumpcode/worktrees/<branch>/`. The clone stays on the base branch, and `maxParallelRun` can run several lumps at once.

Laptop `run` ignores this and always uses your current checkout.

## Several branches

Most projects have one primary branch. A worker can also scan several, for example `dev` and every `feature/*` branch:

```json .lumpcode/local.json
{
  "mode": "dedicated",
  "primaryBranches": ["dev", "feature/*"]
}
```

Two words matter then:

- **Discovery branch**: where the worker finds the lump. A lump opts in with `discoveryBranch` or `discoveryBranches` (globs allowed), which must match `primaryBranches`.
- **Base branch**: where the lump's work branches off and where `finished` is read. Defaults to the discovery branch. Set `baseBranch` to land somewhere else.

How each is resolved:

```text resolution
primary branch  = first exact entry of primaryBranches (or primaryBranch)
discovery       = --discoveryBranch flag
                | first exact discoveryBranch(es) entry on the lump
                | the primary branch
base branch     = lump baseBranch (string, or a function in JS/TS)
                | discovery
```

A lump whose discovery rules are only globs needs `--discoveryBranch <branch>` for manual commands. Laptop `run` ignores discovery rules; `lump-plan` and `lump-status` accept `--discoveryBranch` to preview what a branch would pick. `maximumNumberOfConcurrentBranches` counts open branches per lump across every branch it runs on.

## When two runs collide

Lumpcode locks the folder it is about to change, and separately locks the shared git database so worktrees do not race. A manual `run` **fails fast** if something holds the lock (`workspacePathBusy` or `gitCommonDirBusy`). A worker **waits** up to 15 minutes, then skips and retries next pass.

Locks left by a crash or `stop --force` clear themselves when the next run sees the holder is dead. Do not delete lock files by hand.
