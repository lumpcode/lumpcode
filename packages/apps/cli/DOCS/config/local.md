# Local config

`.lumpcode/local.json` is per machine and gitignored. It says whether this clone is a laptop (`shared`) or a worker (`dedicated`). `run` and `start` refuse to start without it.

`lumpcode setup` asks which mode this machine uses; `lumpcode project-setup` writes `--mode` (default `shared`). Both gitignore the file. Edit it on this machine; do not commit it.

```json .lumpcode/local.json
{
  "$schema": "https://lumpcode.com/schemas/localConfig.schema.json",
  "mode": "shared"
}
```

Worker clone. Setup: [Leave a worker running](../start/worker.md).

```json .lumpcode/local.json
{
  "mode": "dedicated",
  "maxParallelRun": 2
}
```

There is no `--mode` on `run` or `start`. Change this file instead. The worker reads it once, when it starts: run `lumpcode restart` after an edit.

## Modes

### `shared`

This clone is the execution workspace. `lumpcode run` writes on the current named branch. A dirty tree is allowed. The walk does not commit or push unless you type `c` after a successful run (commit only). `lumpcode start`, `restart` and `dashboard` refuse to run here: they need a dedicated clone.

Use on laptops. Walkthrough: [First PR](../start/first-pr.md).

### `dedicated`

This clone is owned by Lumpcode. The worker, and `lumpcode run` here, move its checkout between branches and **discard any change** in it. Each run works in its own execution worktree under `.lumpcode/worktrees/`. Needs linked git worktrees and git 2.33 or newer.

Use on a [worker](../start/worker.md) you do not develop in. How it uses its worktrees: [The worker's worktrees](../start/run.md#the-workers-worktrees).

## Capacity

| Field | Role |
| --- | --- |
| `maxParallelRun` | How many runs the worker has at once, for the whole project, every group included. Default `1`. `lumpcode start --maxParallelRun` overrides it; `restart` keeps that value, `stop` then `start` without the option drops it. A `lumpcode run` does not count. |
| `maxDiscoveryWorktrees` | How many checkouts the worker may use to read lumps on their discovery branches, this clone included (the others live in `.lumpcode/discovery/<n>/`). Default `maxParallelRun`, minimum 1. Set `1` on a small disk. |

`workspaceStrategy` was removed in 0.12.0: it prints a warning and is ignored. See [Migrate to 0.12](../reference/migrate-0-12.md#each-run-gets-its-own-worktree).

## Other local-only fields

| Field | Role |
| --- | --- |
| `disabled` | Pause **every** lump on this machine’s worker. Its groups still fire, and plan nothing. Manual `run` is unaffected. |
| `verbose` | Lump default for engine logs. Not valid on `project.json`. |
| `primaryBranch` / `primaryBranches` | Override the committed primary. Local wins. |
| `logRetention` | `{ "maxAgeDays": n }`. Omitted: keep 14 days. `0` keeps everything. Deletes old transcript and history files and trims the worker log and finished queue records, on `run` and on each worker cleanup pass. |
| `envFiles` | Overrides the [project's `envFiles`](project.md#prepare-every-worktree) on this machine. |

`command` (filling in the lump's `agent.command`), `maximumNumberOfConcurrentBranches`, `keepHistory`, and `writeTranscripts` may also live here as lump defaults (`command` is a tag only, not a `.ts` path). `refreshCommand` here overrides the project's on this machine. Omit `writeTranscripts` means on. Deprecated `projectBaseBranch` is accepted as a primary alias (warns once). `discoveryBranch` / `discoveryBranches` are rejected here; those belong on the lump.

Unknown keys fail the parse, including project-only keys such as `projectName`.

## Several primary branches

`primaryBranches` is a **dedicated-worker** feature: one worker can scan `dev` and every remote `feature/*`. Set it in `project.json` for every clone, or here to override it on one machine. Shared mode uses only the primary branch and does not expand globs.

Rules, short:

- The primary is the first **exact** entry. An all-glob list is invalid.
- On a worker, each lump `discoveryBranch` must match the configured list: an exact name equal to an entry or matched by one of its globs, or a glob written exactly as an entry. Otherwise the lump is not planned there.
- A lump name may exist on several scanned branches; each copy runs on its own branch.

How discovery and base branches resolve: [Several branches](../start/run.md#several-branches).

Committed [groups](groups.md) under `.lumpcode/groups/` are dedicated-only: they choose which lumps the worker runs and when. A group's `discoveryBranch` must be one of the branches `primaryBranches` expands to.

More on workspaces and locks: [how a run works](../start/run.md).
