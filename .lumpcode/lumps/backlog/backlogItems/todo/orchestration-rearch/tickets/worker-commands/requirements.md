# Requirements: Worker commands

| Field | Value |
| --- | --- |
| **Backlog** | `worker-commands` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `supervisor` |
| **Packages** | `@lumpcode/cli` (commands), `packages/apps/dashboard` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Operators drive the worker with commands that today speak in daemons. They become one worker per project, with groups as config.

## Goals

Implement parent decisions [14](../../requirements.md#d14) to [16](../../requirements.md#d16):

1. `start`, `stop`, `restart`: their mechanics (`startWorker`, drain, `--force`, restart order, 0.11 processes) come from the `supervisor` ticket. Here: refused in shared mode; "already running" said with the pid; options left `--maxParallelRun` and `--verbose`; every per-daemon option and its code removed.
2. Only `start`, `restart` and an accepted `setup` launch the worker (parent [1a](../../requirements.md#d1a)): no observation command launches it.
3. `worker-status` says "the worker should run but does not: run `lumpcode start`" when `desired` is `running` and no supervisor holds its lock.
4. `worker-status` (`--json`): processes (from `listLiveWorkerProcessLockHolders`: pid, start id, CLI version), capacity (worker LumpExecutions / `maxParallelRun`, `run` LumpExecutions apart), groups, watched branches, discovery worktree slots, queues; reads `OrchestratorStatus` and the queues.
5. `worker-log`: `--process`, `--execution <lumpExecutionId>`, follow by default, `--noFollow`, `--lines`, `--json`.
6. `transcript`: `--execution <id>` (default the latest of `--lumpName`), `--list`; says when `writeTranscripts: false` left none.
7. `cancel` (decision [16](../../requirements.md#d16)).
8. The dashboard reads the `worker-status` shape.

## What it removes

Commands `daemon-status`, `daemon-log`, `supervisor-log`, `supervise` (the `supervisor` ticket left it as a stub), and their last helpers that the `supervisor` ticket kept (`spawnDetachedLumpcodeWithPidFile`, `claimPidAndWriteMeta`, `testing/withAliveDaemon` once no test needs a 0.11 process; `migration-and-docs` deletes what the 0.11 stop still uses); per-daemon options of `start` / `stop` / `restart` (`--daemonId`, `--include`, `--exclude`, `--cronSetup`, `--superviseOnly`, `stopAllProjectDaemons`); their tests. E2E `daemon-scenarios`, `git-driven-daemon-configs` and harness `daemonHelpers` are rewritten as worker scenarios.

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

The parent's acceptance criteria as E2E on real temporary repos with the CLI bundle (`npm run test:e2e:ci`): process kills, executor kill, drain and `--force`, upgrade and `restart`, network cut, concurrent `run`s, force-push, more branches than slots, the branch cap.

## Acceptance criteria

- Every parent acceptance criterion has a passing E2E scenario.
- No command or option mentions a daemon.
