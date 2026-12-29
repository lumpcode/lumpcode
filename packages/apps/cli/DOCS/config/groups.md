# Groups

A group is a committed file that tells the [worker](../start/worker.md) which lumps to run and when. The worker reads groups from git, so a new group, or a change to one, applies once you push it.

`lumpcode setup` and `lumpcode project-setup` write one group, `global`: every lump, every five minutes, defined on your primary branch (`main` below). Commit and push it, and most projects never need another.

```json .lumpcode/groups/global.json
{
  "$schema": "https://lumpcode.com/schemas/groupConfig.schema.json",
  "discoveryBranch": "main",
  "cron": "*/5 * * * *"
}
```

If no watched branch has any group file in `.lumpcode/groups/`, the worker falls back to an implicit `default` group on your primary branch: every lump, every five minutes in UTC. `lumpcode worker-status` lists it as `implicit`. Any group file turns that fallback off, even a `disabled` one, an invalid one, or an inert copy that names another branch. So do 0.11 files left in `.lumpcode/daemons/`: the worker no longer reads them, schedules nothing, and `start` and `worker-status` warn until you [convert them to groups](../reference/migrate-0-12.md#daemons-become-groups). When no group applies, `worker-status` says the worker schedules nothing. Groups are ignored in `shared` mode.

## File shape

The path is `.lumpcode/groups/<id>.json` (or `.yml`, `.yaml`). The file name is the group id: letters, digits, `_` and `-`. Only `discoveryBranch` is required.

```json .lumpcode/groups/backlog.json
{
  "$schema": "https://lumpcode.com/schemas/groupConfig.schema.json",
  "discoveryBranch": "dev",
  "include": ["backlog", "bugfixes"],
  "weights": { "backlog": 3 },
  "cron": { "expression": "*/10 8-20 * * 1-5", "timezone": "Europe/Paris" }
}
```

| Field | Role |
| --- | --- |
| `discoveryBranch` | Required. The branch this file is committed on: an exact name, no `*` or `?`. |
| `include` | Lump names the group covers, `*` globs allowed. Omit for every lump. |
| `exclude` | Lump names removed after `include`, globs allowed. |
| `weights` | Exact lump names to an integer from 1 to 10. A lump left out weighs 1. A weight for a lump the group does not cover does nothing; the worker log warns about it each time the group fires. See [Weights](#weights). |
| `cron` | When the group fires. A string is one cron expression in UTC; `{ "expression", "timezone" }` takes an IANA timezone. Omit for every five minutes. |
| `disabled` | `true` stops the group from firing. |

Unknown keys make the file invalid. The one exception is a 0.11 `maxRunsPerTrigger`, which is ignored with a warning in the worker log ([delete it](../reference/migrate-0-12.md#daemons-become-groups)). Editors validate it through `$schema`, which the CLI ignores.

## Where the worker reads groups

The worker reads groups from every branch it watches. That is `primaryBranch`, or every remote branch `primaryBranches` expands to, globs like `feature/*` included ([project config](project.md), overridable in [local config](local.md#several-primary-branches)). It keeps a file only on the branch its `discoveryBranch` names. A copy of the file on another branch does nothing. So a group is changed, paused or removed by a commit on its own branch.

`discoveryBranch` says where the group is defined, not where its lumps run: a group covers its lumps on every branch they are discovered on.

The worker reads a group with git alone, without checking the branch out or running any of your code. A group change applies on the next check of the remote (about every 30 seconds), even when that branch's `refreshCommand` is broken. A pushed `project.json` change, a `local.json` edit or a new CLI version needs `lumpcode restart`; a group does not.

## When a group fires

At each cron occurrence, the group queues one turn for each lump it covers. The worker then plans each turn: it finds the lump's next contexts that are `toDo` and free, and starts a run for them, or ends the turn when there is nothing to do. A lump with nothing to do costs no run.

- A group fires again only once its previous turns are done. A slow worker never piles up turns.
- An occurrence missed while the worker was stopped fires once when it is back, not once per missed occurrence.
- A new group, or one that you enable again, waits for its next occurrence.
- How many runs happen at once is per project, not per group: `maxParallelRun` in [local config](local.md).
- A lump's own caps still apply: its turn plans nothing while `maxParallelRuns` runs of it are queued or running, or while `maximumNumberOfConcurrentBranches` of its branches are open. See [lump config](lump.md).

## Weights

Weights share runs between the lumps of one group. Each time the group fires, a lump gets as many turns as its weight. With `{ "backlog": 3 }` and `docs` left at 1, `backlog` gets three runs for each `docs` run, interleaved (`backlog`, `backlog`, `docs`, `backlog`). A lump with fewer free contexts than its weight gets fewer runs; its share goes to nobody in that round.

Weights are relative: the worker divides them by their greatest common divisor first. `{ "backlog": 6, "docs": 2 }` gives the same 3-to-1 cycle of four turns, and a weight on the only lump of a group still gives it one turn per fire. For more runs per fire, fire more often with `cron`.

A lump covered by two groups gets turns from both.

## Several schedules

One group has one schedule. For two schedules, commit two groups and keep their lumps apart with `include` and `exclude`, or a lump gets turns from both. Example: [Different schedules per lump](../examples/building-blocks.md#different-schedules-per-lump).

## Pause a group or a lump

- One group: set `"disabled": true` (or delete the file) on its branch and push. Turns it already queued and not yet planned end `cancelled`; runs already started finish. Dropping a lump from `include` (or adding it to `exclude`) cancels that lump's queued turns the same way.
- One lump: set `disabled` on the lump. Every group skips it.
- Every lump on one worker: `"disabled": true` in that worker's [local config](local.md), then `lumpcode restart`. Groups still fire and plan nothing.

## Check your groups

`lumpcode worker-status` lists each group with its branch, cron, next and last fire, and its state: `ok`, `disabled`, `invalidFile` (with the error), or `duplicateId` (the same id on two branches, or in two files of one branch: no copy runs). See [A group never fires](../reference/troubleshooting.md#a-group-never-fires).
