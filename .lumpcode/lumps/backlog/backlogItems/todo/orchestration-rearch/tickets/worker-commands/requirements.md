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

1. `start`: starts the supervisor; already running: no-op, said; no check of the main worktree (a dedicated discovery worktree slot, parent [5](../../requirements.md#d5)); refused in shared mode; keeps `--maxParallelRun` and `--foreground`; `--verbose` stored in `state.json`.
2. `stop`: drains by default (no new executor; running ones push; queue kept); `--force` stops executors cleanly (cancelled), killing those that do not exit in time; never touches a `lumpcode run`.
3. `restart`: restarts supervisor and orchestrator, waits for old processes to exit, leaves executors running.
4. `worker-status` (`--json`): processes, capacity (worker LumpExecutions / `maxParallelRun`, `run` LumpExecutions apart), groups, watched branches, discovery worktree slots, queues; reads `OrchestratorStatus` and the queues.
5. `worker-log`: `--process`, `--execution <lumpExecutionId>`, follow by default, `--noFollow`, `--lines`, `--json`.
6. `transcript`: `--execution <id>` (default the latest of `--lumpName`), `--list`; says when `writeTranscripts: false` left none.
7. `cancel` (decision [16](../../requirements.md#d16)).
8. The dashboard reads the `worker-status` shape.

## What it removes

Commands `daemon-status`, `daemon-log`, `supervisor-log`, `supervise`; per-daemon options of `start` / `stop` / `restart` (`--daemonId`, `--include`, `--exclude`, `--cronSetup`, `--superviseOnly`, `stopAllProjectDaemons`); their tests. E2E `daemon-scenarios`, `git-driven-daemon-configs` and harness `daemonHelpers` are rewritten as worker scenarios.

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

The parent's acceptance criteria as E2E on real temporary repos with the CLI bundle (`npm run test:e2e:ci`): process kills, executor kill, drain and `--force`, upgrade and `restart`, network cut, concurrent `run`s, force-push, more branches than slots, the branch cap.

## Acceptance criteria

- Every parent acceptance criterion has a passing E2E scenario.
- No command or option mentions a daemon.
