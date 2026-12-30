# Watch it work

A worker runs unattended, but you can see everything it does: a live dashboard, the agent's transcript for each run, the worker log, and what is done per lump, read from git.

| You want to know | Run |
| --- | --- |
| Is the worker up, what is queued and running? | `lumpcode dashboard` or `lumpcode worker-status` |
| What is the agent doing on this lump? | `lumpcode transcript --lumpName <lumpName>` |
| Why did a run skip or fail? | `lumpcode worker-log` |
| Which items are done, pushed, or left? | `lumpcode lump-status --lumpName <lumpName>` |

All of these run on the worker clone. `lump-status` also works on your laptop, because status comes from git.

## Dashboard

```bash
lumpcode dashboard
# Dashboard: http://127.0.0.1:4747
```

A read-only page of what `lumpcode worker-status` prints: the worker's processes, its [Git health](#git-health), its groups and their next fire, and the LumpExecutions queued and running. It refreshes every few seconds and warns when its data is stale. Nothing on the page can start or stop anything.

It stays in the foreground until Ctrl+C. Change the port with `--port`. On a remote worker, keep the default `127.0.0.1` bind and tunnel to it:

```bash
ssh -L 4747:127.0.0.1:4747 my-worker
```

`--bind 0.0.0.0` works but the page has no authentication, and the CLI says so.

## Transcripts

Every worker run writes the agent's live output to a transcript file, one per LumpExecution. Follow the latest one of a lump, or pick one by id:

```bash
lumpcode transcript --lumpName backlog          # the latest of this lump: last 10 lines, then live
lumpcode transcript --lumpName backlog --lines 0 --noFollow   # whole file
lumpcode transcript --list                      # every LumpExecution with its result, oldest first
lumpcode transcript --execution <id>            # one LumpExecution (a unique prefix is enough)
```

`lumpcode run` prints the same feed in the terminal; on a worker clone it also writes the file. A laptop `run` writes none. A run's [followup](../author/followups.md#logs) appends to the same file.

Each prompt and command of a [workflow](../author/workflows.md) gets its own labeled block. Lines from `log` start with `· log:`, a red command ends with `✗ exit <code>` (or `✗ timed out`), and each context ends with the workflow's result:

```text transcript
── UserCard · prompt · Port @src/components/UserCard/index.tsx to Vue 3 (claude-code, session 3f9c2a1b…) ──
…agent output…
── UserCard · shell · retry: npm test ──
…test output…
✗ exit 1
── UserCard · prompt · retry fix 1/3 (claude-code, session 3f9c2a1b…) ──
…
── UserCard · shell · retry: npm test ──
…
· log: tests green
══ UserCard · workflow: succeeded, pushed · "Ported to Vue 3." ══
```

The label is the call's `label` option, or the first line of the prompt or the command text. The session id prefix shows which prompts share a conversation. [Parallel calls](../author/workflows.md#parallel-calls) print their output when they end, each under its own label, repeated when another call printed in between.

Too noisy? Set `agent: { options: { outputDetail: 'quiet' } }` on the lump to keep the agent's messages and drop tool activity. Turn files off with `"writeTranscripts": false` on the lump, `local.json`, or `project.json`. Transcripts older than 14 days are deleted, along with history files and finished queue records, and the worker log is rotated; change that with `logRetention` in [local config](../config/local.md).

## Worker status and log

```bash
lumpcode worker-status            # processes, Git health, capacity, groups, branches, queues
lumpcode worker-status --json     # the same, in full
lumpcode worker-log               # follow the worker log
lumpcode worker-log --noFollow --lines 100
lumpcode worker-log --execution <id>      # every line of one LumpExecution
lumpcode worker-log --process orchestrator
```

`worker-status` works whether the worker runs or not. It shows whether the worker is running, draining after `stop`, stopped, or should run but does not (then run `lumpcode start`). It shows its [Git health](#git-health), lists each [group](../config/groups.md) with its next and last fire, the discovery worktrees, the turns waiting to be planned, and the LumpExecutions queued and running, with the ids `cancel` takes. Finished runs are in `transcript --list`.

The worker log is the story of the worker: groups that fired, what was planned and skipped and why (disabled, too many open branches, a branch not ready), each run's refresh, commit and push, and errors. Each line starts with its time, then its process in brackets: `supervisor`, `orchestrator:tick`, `orchestrator:planner`, `orchestrator:dispatcher`, `orchestrator:health`, or `executor <id>`. Filter with `--process` or `--execution`. The agent's output is in the transcript, not here.

### Git health

The worker checks that the worker clone can still read and push to `origin`, so an expired token or a read-only key shows up before a run fails at `git push`.

- **Read:** every 30 seconds, from the `ls-remote` the worker already runs.
- **Write:** at start, then every 5 minutes, a `git push --dry-run` that changes no ref on the remote. It runs again sooner after a failed run, a failed fetch, or when read access comes back. A run that pushes counts as a passing write check.

`worker-status` and the dashboard show a `Health` section with each check's result and time; a failing check also shows its error and when it last passed, and adds a note at the top. With the worker stopped they show the last recorded result. The log gets one `[orchestrator:health]` line when a check first runs, fails, changes error, or recovers, and nothing while it stays the same.

The checks only report: a failing check never pauses the worker's groups or runs.

## Cancel a run

```bash
lumpcode cancel <id>                # a queued or running LumpExecution, or a queued turn
lumpcode cancel --lumpName backlog  # everything queued or running for this lump
```

A running LumpExecution stops its agent and pushes nothing; its contexts go back to `toDo`. `--force` kills one that does not stop. Cancelling does not remove the work: a later run can plan it again. To stop for good, disable the lump, or finish the context with `lumpcode context-status --setToFinished`.

## What is done

```bash
lumpcode lump-status --lumpName backlog
```

Each item is `toDo`, `branchPushed` (a branch with its marker is on the remote, not merged yet), or `finished` (merged). This is read from your git remote, so it is the same on every machine. See [How a run works](run.md#where-done-lives).

## Keep a record per item

`keepHistory: true` on a lump appends every prompt and command of a workflow, with its output, to `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml`, on the laptop and the worker. Useful when you tune a prompt across several items. It is gitignored, since agent output can contain secrets, and deleted after 14 days like transcripts (`logRetention`).
