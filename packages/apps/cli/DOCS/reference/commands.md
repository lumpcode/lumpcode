# Commands

Every `lumpcode` subcommand, grouped by job. Flags are camelCase and arguments come before options.

Run `lumpcode` from the repo root that contains `.lumpcode/` and a git checkout (`.git/` or a linked-worktree `.git` file). Commands that need a project fail if `.lumpcode/` is missing or `git rev-parse --git-dir` fails. Boolean flags are presence-only. `--help` works on every command.

**`--json`** — one envelope: `{ "messages": ["…"], "data": { } }`. Success on stdout, failure on stderr (non-zero exit). Operational `info` / `warn` / `verbose` are suppressed; operational `error` still prints.

**`--verbose`** — extra engine detail on `run` / `start` (OR-merged with lump `verbose`). `start --verbose` applies to every worker process until the next `stop`. `lumpcode dashboard` uses it to log failed status reads. Other commands accept the flag and ignore it.

## Everyday

### `lumpcode run <lumpName>`

One run of one lump: load, pick the next `toDo` contexts, run the workflow for each context of the batch ([How a run works](../start/run.md#one-run-step-by-step)). On a laptop (`mode: "shared"`), the agent writes on this branch. After a successful run with contexts, a TTY (not `--json`) offers `[c]` commit LUMP markers (no push) or `[e]` exit dirty. On a worker clone (`dedicated`), it runs one LumpExecution in its own execution worktree, then commits and pushes `lump/…`; a context whose workflow returns `{ push: false }` is left out. In shared mode `push` is ignored, and the prompt lists each context's `message` first. It works whether the worker runs or not, does not count toward `maxParallelRun`, and Ctrl-C cancels it.

| Option | Role |
| --- | --- |
| `--discoveryBranch` | Concrete discovery branch. Required when the lump’s rules are pattern-only. Ignored by `run` in shared mode (warned). |
| `--contextName` | Run this context. It still has to be `toDo`, and its `dependsOnContexts` still have to be `finished`. Priority and `numberOfContextsPerBranch` do not pick a different context. |

Success includes a skipped run (`disabled`, or nothing to do). On a worker clone, it fails when the lump already has `maximumNumberOfConcurrentBranches` open branches, naming them; a context held by a run the worker left queued is skipped, and the message names `lumpcode cancel`. A shared `run` fails with `workspacePathBusy` when another run holds this checkout, stays on it, and does not push.

### `lumpcode lump-plan <lumpName>`

Validate and preview. Does **not** reset git, run the agent, call the workflow, commit, or push. A lump without `workflow` or `contexts`, or with a field 0.12.0 removed, fails ([Migrate to 0.12](migrate-0-12.md#the-lean-lump-config)). It prints any config warning, and the resolved agent after the local and project layers (`agent: claude-code (model …)`; `--json`: `agent`). It also prints one `authoring:` line per Lumpcode package the lump imports, and warns when a project copy's version differs from the CLI's (`--json`: `authoringPackages`). See [Packages](packages.md).

| Option | Role |
| --- | --- |
| `--contexts` | Print resolved context names (variables too with `--json`). |
| `--todoOnly` | Filter the listed contexts. |
| `--plan` | Dry-run of the branch, git strings, and batch `run` would pick next (remote todo). |
| `--contextName` | One context. |
| `--discoveryBranch` | Concrete discovery (shared: filter only). |

Depth: `--plan` > `--contexts` > validate only.

### `lumpcode lump-status`

Recompute `contextStatusRecord.json` from remote git. `--lumpName` optional (all loadable lumps). `--silent` for summary lines only. `--discoveryBranch` as on `lump-plan`.

## Setup

### `lumpcode setup`

Interactive first-run drive: preflight, optional skill, then scaffold a fresh `.lumpcode/` (with the [`global` group](../config/groups.md)) or resume a hole. It asks for TypeScript (default) or JavaScript; JSON is not offered. The first lump it writes is a [workflow](../author/workflows.md) stub: one context per file with the confirmed suffix, one `agent.prompt` per context, and the agent you picked as `command`. It writes `.lumpcode/tsconfig.json` when missing, for [editor types](packages.md#editor-types), and never installs packages. Already valid `local.json` plus a lump is a no-op. Resume keeps `project.json`, writes this machine’s `local.json` when missing (extra keys stay), and skips the lump stub, edit, and run when a config already exists. Shared never starts a worker. Dedicated asks whether to leave a worker running when `local.json` was the hole; `.lumpcode/groups/global.json` must be committed and pushed for the worker to see it. Does not open a pull request. Needs a TTY; `--json` fails. Scripts should use `project-setup`, which still refuses an existing `.lumpcode/`.

| Option | Default |
| --- | --- |
| `--projectPath` | `.` (resolved to the git work tree) |

### `lumpcode project-setup`

Creates `.lumpcode/` (`project.json`, `local.json`, the `global` group in `groups/global.json`, empty `lumps/` and `commands/`, gitignore entries). Commit and push the group for a worker to see it. Fails if `.lumpcode/` already exists, the path is not a directory, or it is not a git work tree. Flags only.

| Option | Default |
| --- | --- |
| `--projectPath` | `.` |
| `--projectName` | inferred from origin / basename |
| `--mode` | `shared` |
| `--primaryBranch` | `main` |

### `lumpcode lump-create <lumpName>`

Scaffolds `config.ts` (default) or `config.js` with `--config js`: a `contexts` function plus a one-prompt [`workflow`](../author/workflows.md), with `agent: { command: 'claude-code' }` unless `project.json` or `local.json` already sets a default `command`. `--config` takes `ts` or `js`. Fails if a config already exists in that folder. `lumpName` cannot contain `/` or `.` / `..`. Like `setup`, it writes `.lumpcode/tsconfig.json` when missing.

## Worker

These run on a [worker](../start/worker.md) clone (`mode: "dedicated"`). The worker is the project's background processes; committed [groups](../config/groups.md) choose which lumps it runs and when. Only `start`, `restart` and `setup` launch it. Its files live in `~/.lumpcode/workers/<projectName>/`, its log in `worker.log` there.

### `lumpcode start`

Starts the worker, detached. Already running: says so and does nothing. Dedicated-only (`sharedModeNoWorker` in `shared` mode). Needs git 2.33 or newer. Refuses while the project's 0.11 background processes are alive: run `lumpcode stop` once ([Migrate to 0.12](migrate-0-12.md#stop-the-011-daemons-once)).

| Option | Role |
| --- | --- |
| `--maxParallelRun` | How many LumpExecutions run at once. Overrides `local.json`; `restart` keeps it, `stop` then `start` without it drops it. |
| `--verbose` | Extra detail from every worker process. |

The worker reads `project.json` (from your git remote's primary branch) and `local.json` once, when it starts: run `restart` after a change. Lumps and groups are read from git as they change. There is no foreground mode: run `start`, then `worker-log`, which follows.

### `lumpcode stop`

Drains: no new LumpExecution starts, running ones finish (push included), then the worker stops. With runs in progress it returns at once (`draining`); `worker-status` follows the drain, and a `start` during it cancels the drain. Never touches a `lumpcode run`. Also stops the project's 0.11 background processes and removes their files.

| Option | Role |
| --- | --- |
| `--force` | Also stop the running LumpExecutions: agents stopped, nothing pushed, worktrees removed, contexts back to `toDo`. One that does not stop in time is killed; the next `start` cleans it up. |

Queued LumpExecutions stay queued for the next `start`; `cancel` removes them.

### `lumpcode restart`

Restarts the worker's long-lived processes, one after the other, so a new CLI version or a `local.json` edit applies. Running LumpExecutions go on. Keeps the stored `--maxParallelRun` unless given a new one. Use it after `npm i -g lumpcode`.

### `lumpcode worker-status`

The worker's state, whether it runs or not: running, draining, stopped, or "should run but does not" (run `lumpcode start`). Then its processes with pid and CLI version, its [Git health](../start/observe.md#git-health) (read and write access to `origin`, with the error and last success when a check fails), its capacity (LumpExecutions running out of `maxParallelRun`; `lumpcode run` ones apart), each group (branch, cron, next and last fire, `ok` / `disabled` / `invalidFile` / `duplicateId`), the watched branches, the discovery worktrees (branch, commit, last error), the due queue (group turns waiting to be planned, oldest first) and the execution queue (LumpExecutions queued and running, with lump, contexts, branch and id). Finished runs are not shown: see `transcript --list`. `--json` prints the full shape.

With no group files on any watched branch (and no legacy `.lumpcode/daemons/`), it shows the implicit `default` group; when no group applies (for example legacy daemon files or only inert group copies), it says the worker schedules nothing and only `lumpcode run` starts work.

### `lumpcode worker-log`

Prints the worker log and follows it live. Each line starts with its process: `supervisor`, `orchestrator:tick`, `orchestrator:planner`, `orchestrator:dispatcher`, `orchestrator:health`, `executor <id>`, or `followup <id>`, and quotes the LumpExecution or turn id it is about.

| Option | Role |
| --- | --- |
| `--process` | Keep one process's lines. `orchestrator` matches all its lines, `executor` every executor, `followup` every followup host. |
| `--execution` | Keep the lines that quote this LumpExecution or turn id. |
| `--noFollow` | Print and exit. |
| `--lines` | Lines to print first. Omitted is 10; `0` is the whole file. |

`--json` with `--noFollow` prints `{ logFilePath, lines }`. The agent's output is in `transcript`, not here.

### `lumpcode transcript`

Prints and follows the agent transcript of one LumpExecution: `--execution <id>` (a unique prefix is enough), or the latest of `--lumpName`. `--list` lists LumpExecutions (id, lump, contexts, branch, result), oldest first; with `--lumpName`, only that lump's. `--noFollow` and `--lines` work as on `worker-log`. With `writeTranscripts: false` there is no transcript, and it says so.

### `lumpcode cancel [id]`

Cancels a queued or running LumpExecution, or a group turn still queued, by its id from `worker-status` (a unique prefix is enough). A queued one is dropped and its contexts are free again. A running one stops its agent, pushes nothing, removes its worktree, and its contexts go back to `toDo`; one already pushing finishes the push.

| Option | Role |
| --- | --- |
| `--lumpName` | Cancel every queued turn and every queued or running LumpExecution of this lump. |
| `--force` | Kill a running executor that does not stop in time. |

Cancelling does not remove the work: a later run can plan it again. To stop for good, disable the lump, or finish the context with `context-status --setToFinished`.

### `lumpcode dashboard`

One read-only page of what `worker-status` prints, `Health` card included. Dedicated-only (`sharedModeNoWorker` on a shared checkout). Stays in the foreground until Ctrl+C or SIGTERM. Does not open a browser.

| Option | Default | Role |
| --- | --- | --- |
| `--port` | `4747` | Port from 1 through 65535. A taken port fails with `portInUse`. |
| `--bind` | `127.0.0.1` | Address to listen on. |

Prints `Dashboard: http://<bind>:<port>` (IPv6 hosts are bracketed). Loopback binds (`127.0.0.1`, `::1`, `[::1]`, `localhost`) do not warn. Any other bind prints that the page has no authentication, then still serves.

The page refreshes about every 5 seconds. A failed read keeps the last good snapshot. A snapshot at least 30 seconds old shows a warning. Nothing on the page starts, stops, or cancels anything.

With `--json`, startup is one object that includes `url` and, when the warning applies, `bindWarning`. Refreshes do not print another JSON line. `--verbose` logs failed status reads.

### Removed in 0.12.0

The 0.11 status and log commands, and the `start` and `stop` options that picked lumps and schedules, fail and name their replacement. See [Migrate to 0.12](migrate-0-12.md#removed-commands-and-options).

## Sessions

The agent sessions this project's lumps hold on this machine: what they are and when they end is in [Sessions](../author/workflows.md#sessions). Both commands read the current project.

### `lumpcode session-list`

```text
$ lumpcode session-list --lump backlog
LUMP     CONTEXT   NAME     COMMAND      SESSION ID                            LIFESPAN     OWNER  LAST USE          IDLE
backlog  add-auth  —        claude-code  77c0e4b1-2d9a-4f3e-8b6c-0a1d2e3f4a5b  ephemeral    live   2026-12-20 08:41  0
backlog  add-auth  default  claude-code  9b1e0d2a-7c4f-4a8e-b3d2-1f6e5c4b3a29  ephemeral    live   2026-12-20 08:41  0
backlog  add-auth  writer   claude-code  3f2a9c1e-5b7d-4e21-9a0c-8d1f2e3b4c5d  context 14d  dead   2026-12-19 10:02  1
```

One row per session, sorted by lump, context and name. `NAME` is `—` for an anonymous session. `SESSION ID` is the agent's full id. `LIFESPAN` is `ephemeral` or `context <maxIdleDays>d`. `OWNER` says whether the process running the session is `live` or `dead`. `LAST USE` is local time, `IDLE` whole days since then. With no session, it prints `No sessions.`.

| Option | Role |
| --- | --- |
| `--lump` | Keep the sessions of this lump. |
| `--context` | Keep the sessions of this context. |

`--json` puts the records in `data`, each with `cwd` (the workspace the session was created in), `ownerLive`, `idleDays` and its other fields.

### `lumpcode session-delete`

Deletes every session that matches, the record and the agent's data, and prints them:

```text
$ lumpcode session-delete --lump backlog --context add-auth --name writer
Deleted 1 session(s):
backlog / add-auth / writer (claude-code 3f2a9c1e-5b7d-4e21-9a0c-8d1f2e3b4c5d)
```

| Option | Role |
| --- | --- |
| `--lump` | Required. The lump whose sessions to delete. |
| `--context` | Only the sessions of this context. |
| `--name` | Only the sessions with this name. |

With no match it prints `No session matches.` and exits 0. A session a running workflow holds is deleted too; a `'context'` one continues in a new session on that workflow's next prompt. When the agent's data cannot be deleted, it warns `agent data left` for that session; the record is removed anyway.

## Followups

The [followups](../author/followups.md) this project's runs left on this machine. Both commands read the current project, and work whether the worker runs or not.

### `lumpcode followup-list`

```text
$ lumpcode followup-list --lump tickets
ID               LUMP     CONTEXTS  BRANCH                 HOST  STARTED
le-7f3a9c1e2b4d  tickets  add-auth  lump/tickets/add-auth  live  2026-12-20 08:41
```

One row per followup, oldest first. `BRANCH` is `—` when the run pushed nothing. `HOST` is `live`, `dead` (the worker starts it again), `dormant` (the lump's config has no `followup`) or `closing`. `STARTED` is local time. With no followup, it prints `No followups.`.

| Option | Role |
| --- | --- |
| `--lump` | Keep the followups of this lump. |
| `--context` | Keep the followups with a context of this name. |

`--json` puts the followups in `data`, each with `discoveryBranch`, `baseBranch`, `workBranch`, `pushed`, `contexts` (name and `pushed`), `hostLive`, `dormant`, `closing` and `workspacePath`. The kit helper `listFollowups` reads this output.

### `lumpcode followup-close <id>`

Closes one followup by its id from `followup-list`: its `onClose` handlers run with `reason: 'closed'`, then its sessions, worktree, local branch and record are removed ([Close a followup](../author/followups.md#close-a-followup)). It waits up to 30 seconds for a live host, then says the host is still finishing. With no live host, it runs the close itself. An unknown id fails with `Followup "<id>" not found.`.

| Option | Role |
| --- | --- |
| `--force` | Kill the host and its calls, skip the `onClose` handlers, and clean up now. |

`--json` prints `{ id, status }`, with `status` `closed`, `closing` or `forcedClosed`.

## Repair

### `lumpcode context-status <lumpName> <contextName>`

One row after refresh. `--discoveryBranch` as on `lump-plan`. `--setToFinished` writes an empty marker commit on the lump's [base branch](../start/terms.md#branches) and pushes that branch. Use after a squash that dropped the `LUMP:` line.

### `lumpcode clean`

`git fetch --all`, then deletes matching remote refs and local branches, plus worktrees under `.lumpcode/worktrees/`. A branch or worktree a followup holds is skipped, with a message, until `followup-close`. `--lumpName` scopes to `lump/<name>/*`. `--contextName` requires `--lumpName` and deletes `lump/<lumpName>/*` branches whose unmerged commits carry that marker.

### `lumpcode reset-presets`

Shipped presets live in `~/.lumpcode/commands/presets/<cliVersion>/`, one folder per installed CLI version. Each CLI reads only its own folder, and the first config load installs it when it is missing (an upgrade with `--ignore-scripts` or `CI=true` included), so two CLI versions on one machine never overwrite each other. `reset-presets` rewrites the current version's folder with the shipped modules; other versions' folders are left alone. No project required.

## Three commands named “status”

Do not mix these up with the three **context** states (`toDo`, `branchPushed`, `finished`).

| Command | Answers |
| --- | --- |
| `worker-status` | Is the worker up? Its groups, what is queued and running. |
| `lump-status` | Per-context git status for a lump. |
| `context-status` | One context row; optional force-finished. |
