# How a run works

What happens when you type `lumpcode run`, how a worker differs, and how Lumpcode remembers what is done without a database. This page is the canonical reference for branches, workspaces, and locks.

## One run, step by step

On a laptop (`mode: "shared"`), `lumpcode run myLump`:

1. **Loads** the lump config. A `disabled` lump stops here with exit code 0.
2. **Picks work.** Builds the context list, asks git which contexts are still `toDo`, skips those waiting on a dependency, sorts by `priority`, and takes the next batch (one context unless `numberOfContextsPerBranch` says more). `lumpcode run myLump --contextName <name>` runs that context instead: it still has to be `toDo` with its dependencies `finished`, and priority does not move it behind another context.
3. **Runs** the lump's `prepare` (when set), then the workflow for each context, one after the other, on your current branch: your prompts, your agent, your checks. `finish` runs last, with no `branch`, since nothing is pushed.
4. **Asks** at the end: `c` to commit with markers (no push), or `e` to leave the tree as is.

On a worker, and for `lumpcode run` on a worker clone (`mode: "dedicated"`), each run is one **LumpExecution**:

1. **Read.** In a discovery worktree brought to the latest commit of the discovery branch, load the lump and pick work as above. The picked contexts are reserved, so no other run takes them.
2. **Prepare.** Create an execution worktree at that commit, copy the `envFiles`, run the `refreshCommand`, load the config again, and drop any reserved context that is no longer `toDo`.
3. **Branch.** Switch that worktree to `lump/myLump/<context>` (a short run id instead of `<context>` when the batch has several contexts), cut from the base branch, and run the `refreshCommand` again.
4. **Run** the lump's `prepare` once (when set), then the workflow for each context, one after the other.
5. **Commit** each context with `LUMP: myLump - <context>`, then **push** the branch.
6. **Finish.** Run the lump's `finish` (when set), pushed or not. This is where `openPr` opens a pull request. See [Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch).
7. **Clean up.** Remove the execution worktree and its local branch, unless the lump has a [`followup`](../author/followups.md#when-a-followup-starts): then the followup keeps them until it closes.

Both worktrees are described in [The worker's worktrees](#the-workers-worktrees).

> [!TIP]
> `lumpcode lump-plan myLump --plan` previews what **Picks work** would choose (the branch, the batch, and why other contexts are skipped) without calling the agent or pushing. `--contexts` lists every context instead.

## When a context is not pushed

The workflow's return value decides what happens to its context, and to that context only ([Write a workflow](../author/workflows.md#decide-what-happens-to-the-branch)). `push` defaults to `true`.

| The workflow | That context (worker) | The other contexts of the branch |
| --- | --- | --- |
| returns nothing, `{}`, or `succeeded: true` | Committed and pushed. | Run, and are pushed. |
| returns `succeeded: false` | Committed and pushed, marked as failing. `openPr` opens its PR as a draft. | Run, and are pushed. |
| returns `push: false` | No commit: its changes are discarded and it stays `toDo`. | Run, and are pushed. |
| throws, or runs past `timeoutMillis` | No commit, stays `toDo`. | Not run, and the branch is **not pushed**. |

If `prepare` throws, no context runs, nothing is pushed, and `finish` does not run. Otherwise `finish` always runs, with `failed: true` when a workflow threw.

On a worker, `push: false` resets the workspace to the previous context's commit (`git reset --hard`, then `git clean -fd`), so the next context starts clean. Ignored files survive: the `envFiles`, `node_modules`, and ignored artifacts built by `prepare`. A batch where every context returns `push: false` pushes nothing and ends as `nothingToDo`, not as a failure; those contexts run again on a later run.

In shared mode (a laptop `run`), `push` is ignored and nothing is ever reset in your tree. Every context of the batch runs, then Lumpcode lists each context with the `message` its workflow returned, and the review prompt (`c` to commit, `e` to leave the tree as is) decides for the batch.

When a workflow throws on a worker, the execution worktree is removed and the next run starts from the base again, so nothing half-done is left behind.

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

It is the whole message, or a git trailer under your own subject when the lump sets a [commit message](../config/lump.md#commit-message). Lumpcode looks for it anywhere in the full commit message (`foo` does not match `foo-bar`), so a squash that keeps the commit messages keeps it. These drop it:

- A squash merge that uses the PR title, or the PR title and description, unless that title or body keeps the `LUMP:` line.
- `fixup` in `git rebase -i`, and rewriting the message by hand.

If it is gone, run `lumpcode context-status <lumpName> <contextName> --setToFinished`.

## `run` or `start`

| You want | Command |
| --- | --- |
| One lump, one batch, then your shell back | `lumpcode run <lumpName>` |
| Every lump, on a schedule, unattended | `lumpcode start` on a [worker](worker.md) |

On a worker, committed [groups](../config/groups.md) decide which lumps run and when; the scaffolded `global` group runs every lump every five minutes, and so does the implicit `default` group when the project has no group file at all. A merged lump or a pushed group change is picked up without a restart. Manage the worker with `worker-status`, `worker-log`, `stop`, `restart` and `cancel`, and see it with [`dashboard` and `transcript`](observe.md).

`lumpcode run` does not need the worker: running or stopped, it plans and executes its own run in the terminal, and it does not count toward the worker's `maxParallelRun`. On a worker clone it reserves its contexts like the worker does, so the two never take the same context, and it obeys the lump's `maximumNumberOfConcurrentBranches` and `maxParallelRuns`: at either cap it exits with an error naming the cap. A laptop `run` ignores both caps.

## The worker's worktrees

A worker clone belongs to Lumpcode. It uses two kinds of git worktrees:

- **Discovery worktrees** are where the worker reads lumps. Each holds one discovery branch at its latest commit, after the `envFiles` copy and the `refreshCommand`. The clone's own checkout (the **main worktree**) is the first one; the others live in `.lumpcode/discovery/<n>/`. `maxDiscoveryWorktrees` in [local config](../config/local.md) caps how many there are (default `maxParallelRun`; `1` on a small disk uses the main worktree alone). A discovery worktree moves to another branch only when a run needs that branch, and any change in it is discarded, the main worktree included.
- **Execution worktrees** are where the agent works: one per run, at `.lumpcode/worktrees/<work branch>/`, removed after the push (or when the run's followup closes). `maxParallelRun` caps how many runs the worker has at once.

`lumpcode lump-plan`, `lump-status` and `context-status` on a worker clone also read through a discovery worktree, never from the files you see in the clone. `project.json` is read from your git remote's primary branch, and `local.json` from the clone.

A laptop `run` uses neither: it works in your current checkout.

### Files a run reads

The lump config and everything it imports load from the latest commit of the discovery branch, before the run switches to its work branch. When the lump's `baseBranch` differs from its discovery branch, a file the workflow reads later comes from the base branch, or is missing there. Such a lump reads what it needs when the config loads.

In the config, `files()` in `contexts` and the current directory read the tree the config was loaded from: the discovery worktree while picking work, the execution worktree while running it. `projectRoot` in the workflow's input is the main worktree: use it only for files that exist on that machine alone, such as a gitignored token. Everything the config, its imports and its contexts need before the workflow starts (`.env` files, dependencies, a build the config imports) must come from `envFiles` and `refreshCommand` in [project config](../config/project.md).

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

Two runs never take the same context: on a worker clone, the worker and `lumpcode run` reserve contexts before they start. A context held by a run the worker left queued is skipped, and `run` names `lumpcode cancel`.

Lumpcode also locks each worktree it moves and the shared git database. A run whose execution worktree is still held by another live process ends `failed` (`worktree busy`), and its contexts are planned again later. A laptop `run` fails fast if another run holds the checkout (`workspacePathBusy`).

Locks left by a crash or `stop --force` clear themselves when the next process sees the holder is dead. Do not delete lock files by hand.
