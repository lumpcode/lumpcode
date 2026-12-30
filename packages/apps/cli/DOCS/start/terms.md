# Core terms

Lumpcode has a small vocabulary. Six words carry most of the docs.

| Term | Meaning |
| --- | --- |
| **Lump** | One software factory: a folder at `.lumpcode/lumps/<lumpName>/` with a config that says what to work on, the workflow for each piece, and which agent. |
| **Context** | One unit of work in a lump: a file, a component and its test, a ticket, a package. It has a `name` and `variables` the workflow reads. |
| **Workflow** | The async function that does one context's work: it prompts the agent, runs commands like your tests, and decides whether the branch is pushed. See [Write a workflow](../author/workflows.md). |
| **Marker commit** | The commit Lumpcode writes for each context it commits, carrying the line `LUMP: <lumpName> - <contextName>` (the whole message, or a trailer under a custom subject). Lumpcode knows what is done by finding that line on your git remote. |
| **Worker** | A clone you never edit, running `lumpcode start`. Committed **groups** tell it which lumps to run and when. |
| **Project** | A git repo with a `.lumpcode/` folder. |

A context is not "one file" by definition, and not "one PR" either. Several contexts can share a branch with `numberOfContextsPerBranch`.

Designing the loop that prompts your agent, instead of prompting it yourself, is **loop engineering**. A lump is one such loop, written down in your repo.

## Status

Each context is in one of three states, read from your git remote:

<ol class="docs-status">
<li><strong>toDo</strong>: no marker commit on the remote yet.</li>
<li><strong>branchPushed</strong>: the marker is on a pushed branch, not merged.</li>
<li><strong>finished</strong>: the marker is on the base branch, usually because you merged the PR.</li>
</ol>

Runs are **resumable**: finished contexts are skipped. `branchPushed` is not finished, so a context that `dependsOnContexts` another waits until you merge.

If a squash drops the `LUMP: …` line, the context looks `toDo` again. Keep the line ([what drops it](run.md#where-done-lives)), or run `lumpcode context-status <lumpName> <contextName> --setToFinished`.

## Two modes

Each machine sets a mode in its gitignored `.lumpcode/local.json`:

| Mode | Where | What `lumpcode run` does |
| --- | --- | --- |
| `shared` | Your laptop | Runs the agent on your current branch. Dirty tree OK. No reset, no push; a workflow's `push` is ignored. |
| `dedicated` | A worker clone | Runs in its own worktree, cuts `lump/<lumpName>/…`, commits, pushes. Discards any change in the clone's checkout. |

`lumpcode start` (the worker) only runs in `dedicated` mode.

## Branches

- **Primary branch**: your integration branch (`main`, `dev`), set in `project.json` or `local.json`.
- **Discovery branch**: where the worker finds a lump. The primary unless the lump sets `discoveryBranch` or `discoveryBranches`.
- **Base branch**: where a lump's work branches off and where `finished` is read. The discovery branch unless the lump sets `baseBranch`.
- **Work branch**: on a worker, `lump/<lumpName>/<contextName>`, or `lump/<lumpName>/<run id>` when the branch carries several contexts. `lump/` is the default prefix; `project.json` [`branchPrefix`](../config/project.md#work-branch-prefix) replaces it. That is what becomes a PR, opened by you or by `openPr` in the lump's `finish`. See [How a run works](run.md#several-branches).

## Words you will see on a worker

- **Group**: a committed file under `.lumpcode/groups/` that picks lumps and a schedule. See [Groups](../config/groups.md).
- **LumpExecution**: one run of one lump on one branch, with the contexts reserved for it. `worker-status`, `worker-log`, `transcript` and `cancel` name each one by its id.
- **Discovery worktree**: a checkout where the worker reads lumps on one discovery branch. The clone's own checkout is the first; the others live in `.lumpcode/discovery/`.
- **Execution worktree**: the folder one LumpExecution's agent edits, under `.lumpcode/worktrees/`, removed after the push (or when the lump's followup closes). See [The worker's worktrees](run.md#the-workers-worktrees).
- **Project workspace**: the clone's main checkout, the one holding `.lumpcode/`. `projectRoot` in workflow inputs.
- **Execution workspace**: the checkout a run works in: your current checkout for a laptop `run`, the execution worktree on a worker.
- **Branch workspace**: the folder the agent and `shell` work in. `workspacePath` in workflow inputs.

`lumpcode worker-log` tags each line with the worker process that wrote it; filter with `--process` ([Commands](../reference/commands.md#lumpcode-worker-log)).
