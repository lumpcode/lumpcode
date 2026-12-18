# Requirements: Memory, skills and AGENTS.md describe the worker

| Field | Value |
| --- | --- |
| **Backlog** | `memory-leftovers` · priority **22** · sub-ticket of `worker-leftovers` |
| **Status** | Pending implementation |
| **Depends on** | `code-leftovers` (memory names the code after its renames and deletions) |
| **Packages** | `.agents/memory/`, `.agents/skills/find-cli-abstractions/`, `.agents/skills/write-requirements/`, the root `AGENTS.md`, one line of `todo/followup/tickets/docs/desc.yml`. No product code, no tests (`stages: [impl]`). |
| **Contract** | [`worker-leftovers/requirements.md`](../../requirements.md) stays canonical (decisions 1 to 3 and 6, the KEEP list); this file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

Memory is what agents read before a task, and today it teaches the 0.11 daemon: `domain/daemon.md` (29 dense lines on `daemonId`, `desired.json`, `DaemonMeta`, ticks, lump lines, `stop --all`), `ontology/worker-and-daemon.md`, and daemon lines in about fifteen other files. It has no file on the worker. The root `AGENTS.md` and two project skills repeat the old names.

## Sources

Read before writing, and link rather than copy (memory "How to write"):

- [`completed/orchestration-rearch/requirements.md`](../../../../completed/orchestration-rearch/requirements.md): Vocabulary, Process map, decisions 1 to 17, Follow-ups.
- [`completed/orchestration-rearch/types.md`](../../../../completed/orchestration-rearch/types.md): worker folder, locks and the races they prevent, queues, planner, branch discovery child, executor, orchestrator status, git.
- The `learnings.md` of each `orchestration-rearch` ticket (what actually landed, names that changed).
- The code under `packages/apps/cli/src/utils/` (`runWorkerSupervisor`, `runOrchestrator`, `orchestratorTick`, `orchestratorPlanner`, `orchestratorDispatcher`, `runExecutor`, `fileQueue`, `workerLocks`, `workerPaths`, `workerState`, `ensureDiscoveryWorktreeLatest`, `refreshRemoteTrackingRefs`, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `groupConfig`, `legacyDaemonProcesses`, `legacyDaemonConfigWarning`, `startWorker`, `internalEntry`). Check every path named in memory exists.

## Goals

1. **`ontology/worker.md`** (new; replaces `ontology/worker-and-daemon.md`, deleted). One bullet per entity, each with its code path: worker (one project's processes on one dedicated clone, state in `~/.lumpcode/workers/<project>/`), supervisor, orchestrator and its three loops (tick, planner, dispatcher), executor, branch discovery child, group (`.lumpcode/groups/<id>.{json,yml,yaml}`, a config, not a process; JSON by decision, see goal 6), cycle and due item, LumpExecution, line (`DiscoveredLine`), discovery worktree pool and slot (main worktree is slot 0), execution worktree, transcript (per LumpExecution), dashboard (`worker-status` as a page). Vocabulary rule: "worker" is the machine and its processes; "daemon" only for 0.11 and its migration; supervisor, orchestrator and executor are internal processes, never commands.
2. **`domain/worker.md`** (new; replaces `domain/daemon.md`, deleted). How the worker behaves, each rule once, linking to `types.md` and to the other domain files for locks, worktrees, branches and config (parent decision 2): only `start` / `restart` (and `setup`) launch it; lifecycle and drain (`state.json` `desired`, `stop`, `stop --force`, `restart`, backoff); `maxParallelRun` counts worker LumpExecutions only; groups and the tick (cron state, coalescing, unseen is not gone); planner batches and weights; dispatcher; executor steps (revalidate, switch, always the latest workflow); `lumpcode run` independent of the worker; orphans and `killExecutionLeftovers`; the supervisor's cleanup order and retention; `cancel`; observation (`worker-status`, `worker-log` prefixes, `transcript --execution`). The 0.11 migration in one bullet: `legacyDaemonConfigWarning`, `removedCliNames`, `legacyDaemonProcesses` (`start` refuses while a 0.11 process lives, `stop` stops it). Still-valid rules from `daemon.md`, rewritten: configs and command modules are trusted executable code; start the worker from a login shell (agent CLIs in `~/.local/bin`); `restart` after `npm i -g lumpcode` or a `local.json` edit; the cross-lump `dependsOnContexts` base-branch warning; agent calls run in their own process group or systemd scope and the executor lists them (replaces the "two leftover kills" bullet). Drop everything else in `daemon.md`.
3. **Other memory files**, daemon parts only:

   | File | Change |
   | --- | --- |
   | `AGENTS.md` (memory root) | `ontology/` row: "worker" instead of "worker and daemon"; `domain/` row: "worker" instead of "daemon". |
   | `ontology/AGENTS.md`, `domain/AGENTS.md` | Rows for `worker.md` replace the daemon rows; `domain/AGENTS.md` intro says worker; `workspaces.md` row: execution and discovery worktrees, no "checkout versus worktree"; `locks.md` row: the worker's locks. |
   | `ontology/branches.md` | "Lump line" becomes "Line": one lump on one discovery branch as branch discovery read it, the unit the planner ranks (`DiscoveredLine`, `orchestration-rearch/types.md`); no `lumpLine` util. Work branch: `lump/<lump>/<branchSuffix>`. |
   | `ontology/project.md` | `local.json` types without `WorkspaceStrategy`; `.lumpcode/groups/` instead of daemon files. |
   | `ontology/workspaces.md` | Branch workspace: shared, the current checkout; on a worker, the LumpExecution's execution worktree `.lumpcode/worktrees/<work branch>/`; discovery worktrees named. No checkout / worktree strategy. (Was a `lean-api/docs` row; done here.) |
   | `ontology/lump.md` | `disabled`: on a worker the lump gives no line (branch discovery), no "daemon `runTick`". `lean-api/docs` edits the file later. |
   | `domain/branch-resolution.md` | Allowlist, shared-mode and refresh bullets: no `validateDaemonLaunch`, `discoverDedicatedLumpsForScanBranch`, tick or `workspaceStrategy`; `start` in shared mode fails `sharedModeNoWorker`; watched branches (`primaryBranches` globs expanded against the tick's `ls-remote`); `refreshCommand` and `envFiles` run on each discovery worktree move and in each executor, read at `origin/<primary>`. |
   | `domain/context-sourcing.md` | "daemon/CLI discovery matching" becomes branch discovery. `lean-api/docs` rewrites the file later. |
   | `domain/engine-lifecycle.md` | Refresh: `refreshRemoteTrackingRefs` (ref refresh into mirror refs, one transaction); a failed refresh fails the executor ("cannot read the remote state"), no all-`toDo` fallback on a worker; transcripts per LumpExecution, not per daemon line. `lean-api/docs` edits the file later. |
   | `domain/locks.md` | Rewritten around the worker's locks (process locks, context reservation lock, discovery worktree slot locks, git common-dir lock, their order) with a link to `types.md` "Locks and the races they prevent"; keep the `workspaceFileLock` protocol, liveness, assumptions, tests and internal-only bullets (liveness: "one process's concurrent acquisitions" instead of "daemon lines"); drop phase 1 / phase 2, `preflightDiscoveryBranchWithLock`, `discoverDedicatedLumpsForScanBranch`, `lockMode` fail versus daemon wait, `killDaemonLeftovers`. Check `drop-legacy-lock-json`'s v0.10.x bullet against the code and keep it only if the code still writes the legacy file. |
   | `domain/project-config.md` | `projectName` names the worker folder; `local.json` without `workspaceStrategy` (ignored with a warning), `maxParallelRun` is the worker's capacity, `maxDiscoveryWorktrees`, `envFiles`, `disabled` pauses every lump on this worker; `project.json` `envFiles` / `refreshCommand` read at `origin/<primary>`; config read once at an orchestrator start (`restart` applies a change). |
   | `domain/repo-lumps.md` | Ops lines: this repo's worker runs `.lumpcode/groups/main.json` (name the lumps it includes, the branch and cron, read from the file); a lump outside every group runs only through `lumpcode run`. No `--include` / `--exclude` / `--cronSetup`, no "global daemon". `lean-api/docs` edits the file later. |
   | `domain/workspaces.md` | Execution worktree per LumpExecution, discovery worktree pool (slot 0 the main worktree, dedicated, discarded on each move), `envFiles`, `claimExecutionWorktreePath`, stale-worktree cleanup by the supervisor; drop checkout / worktree strategy, `runProjectPreflight` / `runPreflight`, scan-branch preflight. Shared mode and `clean` bullets stay. (Was a `lean-api/docs` row; done here.) |
   | `code-conventions/build-and-release.md` | E2E teardown: `useE2eProjects({ stopWorkerOnTeardown })`, no `stopDaemonSafely` / `waitForDaemonIdle`; "after bundle or worker changes". VM bullet keeps the script paths (parent KEEP) and says worker. |
   | `code-conventions/cli-conventions.md` | No `supervise` bullet (the command is gone; internal entries via `LUMPCODE_INTERNAL_ENTRY` are never commands); `~/.lumpcode` holds workers, presets, locks, `auth.json`. `lean-api/docs` edits the file later. |
   | `code-conventions/code-style.md` | Cluster examples become current utils (for example `workerLocks`, `groupConfig`). |
   | `code-conventions/testing.md` | "Worker and lock unit tests" instead of "Daemon/lock". |
   | `writing/articles.md` | "the worker picks it up" instead of "the next daemon tick". |
   | `writing/docs.md` | Published schemas: `groupConfig` instead of `daemonConfig`. `lean-api/docs` edits the file later. |
   | `writing/website.md` | Deploy path filter lists `groupConfig.schema.json` (as `.github/workflows/deploy-website.yml` does). `lean-api/docs` edits the file later. |

4. **Skills.** `find-cli-abstractions/SKILL.md`: "worker state setup" and "git/worker fixture setup" instead of daemon; the wait-helper example names an existing helper (for example `pollUntilPathExists`). `write-requirements/SKILL.md`: "keyed by `lumpName`" (or another live key) instead of `daemonId`; the owner example names live utils (for example "dead-owner cleanup: only `killExecutionLeftovers`; callers do not kill process groups themselves").
5. **Root `AGENTS.md`.** Memory table: `ontology/` "… branches, worker", `domain/` "Changing engine, CLI, worker, recipe, or lump behavior"; layout line: "after bundle or worker changes"; "What not to do": "Do not document `login` or `logout` as operator commands, nor the worker's internal processes (supervisor, orchestrator, executor)" in place of the `supervise` line. The "Groups replace daemons" learned preference moves into `ontology/worker.md` (group bullet: committed JSON or YAML, scheduling data read with `git show` without a refresh, a deliberate exception to TypeScript first, TypeScript groups may come later) and leaves the list. The `postSetupWorkspace*` rule stays for `lean-api/docs`.
6. **Pointer.** `todo/followup/tickets/docs/desc.yml`: "domain daemon" becomes "domain worker" (the file it names is renamed here).

## Non-goals

- The parent's KEEP list; `IDEAS.yaml`, `keep/` items and other lumps' todo items (backlog triage).
- Lean config facts (`contexts`, `agent`, `once`, per-context `push`): `lean-api/docs`.
- User docs, the website, the `lumpcode` skill: already clean.

## Acceptance criteria

- `.agents/memory/domain/daemon.md` and `.agents/memory/ontology/worker-and-daemon.md` are gone; `ontology/worker.md` and `domain/worker.md` exist and are listed in their folder's `AGENTS.md`; each memory `AGENTS.md` lists exactly the files of its folder.
- `git grep -i daemon -- .agents AGENTS.md` returns only lines about the 0.11 migration (`ontology/worker.md`'s vocabulary rule, `domain/worker.md`'s migration bullet, the VM script paths).
- `git grep -E 'lumpLine|workspaceStrategy|DaemonMeta|desired\.json|supervise\b|stop --all|preflightDiscoveryBranchWithLock|discoverDedicatedLumpsForScanBranch|killDaemonLeftovers|daemonConfig' -- .agents AGENTS.md` returns nothing, except `workspaceStrategy` as an ignored `local.json` key in `domain/project-config.md`.
- Every code path named in `ontology/worker.md` and `domain/worker.md` exists.
- No rule is stated twice: `domain/worker.md` links to `locks.md`, `workspaces.md`, `branch-resolution.md` and `project-config.md` for their topics.
