# Watch it work

A worker runs unattended, but you can see everything it does: a live dashboard, the agent's transcript for each run, the scheduler log, and what is done per lump, read from git.

| You want to know | Run |
| --- | --- |
| Is the worker up, what is it running right now? | `lumpcode dashboard` or `lumpcode daemon-status` |
| What is the agent doing on this lump? | `lumpcode transcript --lumpName <lumpName>` |
| Why did a pass skip or fail? | `lumpcode daemon-log` |
| Why did a daemon not start or restart? | `lumpcode supervisor-log` |
| Which items are done, pushed, or left? | `lumpcode lump-status --lumpName <lumpName>` |

All of these run on the worker clone. `lump-status` also works on your laptop, because status comes from git.

## Dashboard

```bash
lumpcode dashboard
# Dashboard: http://127.0.0.1:4747
```

A read-only page for this project's worker: each daemon, the lump and item it is working on, the next pass, and the supervisor that keeps daemons alive. It refreshes every few seconds and warns when its data is stale. Nothing on the page can start or stop anything.

It stays in the foreground until Ctrl+C. Change the port with `--port`. On a remote worker, keep the default `127.0.0.1` bind and tunnel to it:

```bash
ssh -L 4747:127.0.0.1:4747 my-worker
```

`--bind 0.0.0.0` works but the page has no authentication, and the CLI says so.

## Transcripts

Every worker run writes the agent's live output to a transcript file, one per lump per pass. Follow the latest one:

```bash
lumpcode transcript --lumpName backlog          # last 10 lines, then live
lumpcode transcript --lumpName backlog --lines 0 --noFollow   # whole file
lumpcode transcript --list                      # every transcript, newest first
```

On your laptop, `lumpcode run` prints the same feed in the terminal and writes no file.

Each prompt and command of a [workflow](../author/workflows.md) gets its own labeled block, numbered in call order. Lines from `log` start with `· log:`, a red command ends with `✗ exit <code>` (or `✗ timed out`), and each context ends with the workflow's result:

```text transcript
── UserCard · 0.1 prompt · Port @src/components/UserCard/index.tsx to Vue 3 (cursor, session 3f9c2a1b…) ──
…agent output…
── UserCard · 0.2 shell · retry: npm test ──
…test output…
✗ exit 1
── UserCard · 0.3 prompt · retry fix 1/3 (cursor, session 3f9c2a1b…) ──
…
── UserCard · 0.4 shell · retry: npm test ──
…
· log: tests green
══ UserCard · workflow: succeeded, pushed · "Ported to Vue 3." ══
```

The label is the call's `label` option, or the first line of the prompt or the command text. The session id prefix shows which prompts share a conversation.

Too noisy? Set `outputDetail: "quiet"` in `lumpVariables` to keep the agent's messages and drop tool activity. Turn files off with `"writeTranscripts": false` on the lump, `local.json`, or `project.json`. Old transcripts are deleted after 14 days; change that with `logRetention` in [local config](../config/local.md).

## Daemon status and log

```bash
lumpcode daemon-status            # every daemon for this project, plus the supervisor
lumpcode daemon-status --json     # inFlightRuns, nextTickAt, localConfigStale, …
lumpcode daemon-log               # follow the scheduler log
lumpcode daemon-log --noFollow --lines 100
lumpcode supervisor-log           # follow the supervisor log
```

The daemon log is the scheduler's own story: which lumps it found, which it skipped and why (disabled, too many open branches, a busy workspace), and errors. The agent's output is in the transcript, not here.

The supervisor log is the story of the daemons themselves: which ones the supervisor started or brought back, and why a committed [daemon file](../config/daemons.md) was skipped. `supervisor-log` takes the same `--noFollow`, `--lines`, and `--json` flags as `daemon-log`.

`localConfigStale: true` means you edited `local.json` or `project.json` after the worker started. Run `lumpcode restart`.

## What is done

```bash
lumpcode lump-status --lumpName backlog
```

Each item is `toDo`, `branchPushed` (a branch with its marker is on the remote, not merged yet), or `finished` (merged). This is read from your git remote, so it is the same on every machine. See [How a run works](run.md#where-done-lives).

## Keep a record per item

`keepHistory: true` on a lump appends every prompt and command of a workflow, with its output, to `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml`, on the laptop and the worker. Useful when you tune a prompt across several items. It is gitignored; agent output can contain secrets.
