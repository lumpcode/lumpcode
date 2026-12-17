# Requirements: Worker leftovers (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `worker-leftovers` · priority **22** · umbrella |
| **Order** | `orchestration-rearch` (completed 2026-12-17) → **`worker-leftovers`** → `lean-api` |
| **Depends on** | — (`orchestration-rearch` is completed) |
| **Packages** | `@lumpcode/cli` (test helpers, comments, two printed strings, dead utils), `@lumpcode/core` (one comment), `lumpcode` meta package (one comment), `scripts/azure-daemon-vm` (prose), `.agents/memory`, `.agents/skills` (`find-cli-abstractions`, `write-requirements`), the root `AGENTS.md`. Unchanged: DOCS, website, package READMEs, schemas, the `lumpcode` skill, this repo's `.lumpcode` config. |
| **Reference** | [`completed/orchestration-rearch/requirements.md`](../../completed/orchestration-rearch/requirements.md) (vocabulary, decisions) and [`types.md`](../../completed/orchestration-rearch/types.md) (paths, locks, queues). On a conflict about the worker, those win. |

## Problem statement and motivation

`orchestration-rearch` replaced daemons with one worker per project: a supervisor, an orchestrator (tick, planner, dispatcher), one executor per LumpExecution, and committed groups. Its `migration-and-docs` ticket cleaned the user docs, the website, the `lumpcode` skill and the READMEs. What it left still describes the 0.11 model as current:

1. **Memory.** `domain/daemon.md` and `ontology/worker-and-daemon.md` describe `daemonId`, `desired.json`, `DaemonMeta`, croner ticks, lump lines, `supervise`, `stop --all` and `killDaemonLeftovers`, all gone. About fifteen other memory files carry daemon lines: phase 1 / phase 2 locks, checkout versus worktree strategy, preflight, `workspaceStrategy` in `local.json`, `daemonConfig.schema.json`, `stopDaemonSafely`. Memory has no file on the worker at all, so an agent reading memory before a task learns the removed design.
2. **Root `AGENTS.md`** sends agents to memory for "daemon" concepts, forbids documenting `supervise` (no longer a command), and keeps the "Groups replace daemons" learned preference that belongs in memory.
3. **Skills.** `find-cli-abstractions` and `write-requirements` use removed names (`waitForDaemonPidFile`, `resolveDaemonPaths`, `listRunningProjectDaemons`, `daemonId`) as examples.
4. **Code.** Test helpers `createDaemonCommandTestProject` and `daemonTestEnv` (whose getter nothing reads any more), `startedDaemon` in `setup`'s result, two printed strings ("stop the daemon" in the lock busy message, "waiting for daemon" in `pollUntilPathExists`), daemon comments in about ten files, and daemon-era exports with no caller (`lumpLine`, `installProcessShutdown`, `isRunLumpLockWaitTimeoutFailure`).

## Goals

1. Memory states the worker as built, with one ontology file and one domain file for it, and no line presents a daemon, a tick per daemon, a lump line, `workspaceStrategy`, phase 1 / phase 2 preflight or `supervise` as current.
2. The root `AGENTS.md` and the project skills name the worker, never the daemon, except where they speak of the 0.11 migration.
3. CLI code names nothing after a daemon except the legacy 0.11 migration code; no printed string tells the operator to stop a daemon.
4. Daemon-era exports with no caller are deleted with their tests.

## Non-goals (KEEP)

Intentional, left as they are:

- **Legacy 0.11 migration code and its tests**: `legacyDaemonConfigWarning`, `legacyDaemonProcesses`, `removedCliNames` (with `REMOVED_CLI_OPTIONS` in `start`), `LEGACY_DAEMON_STOP_WAIT_MS`, `MIGRATE_DAEMONS_TO_GROUPS_URL`, the `stop` path that stops 0.11 processes, `workerProcessFixture`'s `legacy` option, the 0.11 cases in the `start`, `stop`, `startWorker` and `retainLumpcodeLogs` tests, `e2e/migration-scenarios.test.ts`, `scripts/repo-template.unit.test.mjs`'s "no daemon file is left" case, `groupConfig`'s `maxRunsPerTrigger` and `cronSetup` handling.
- **The `local.json` `workspaceStrategy` warning** (`readProjectLocalConfig`, `DOCS/config/local.md`): `lean-api` decision 15 keeps it a warning.
- **`WorkspaceStrategy` type and `PostSetupWorkspaceFnInput.workspaceStrategy`** (and `DOCS/config/types.md` line showing it): removed by `lean-api/workflow-once` and documented by `lean-api/docs`.
- **Migration pages**: `DOCS/reference/migrate-0-11.md`, `migrate-0-12.md`, and the links into them from `commands.md` and `troubleshooting.md`.
- **Website**: the `/docs/config/daemons` redirect (`docsNav.ts`), the `daemon` search alias (`docsSearch.ts`), `installPrompt.unit.test.ts`'s `not.toContain('daemon')`.
- **VM scripts' names**: the folders `scripts/azure-daemon-vm/` and `scripts/hetzner-daemon-vm/`, the npm scripts `azure-daemon-vm` / `hetzner-daemon-vm`, their `~/.config/*-daemon-vm/` state, the `.gitignore` lines for their `connect.sh`, and the Azure resource defaults `lumpcode-daemon` (renaming would orphan existing VMs and state; `migration-and-docs` kept them on purpose). Only their prose changes.
- **The `daemon` keyword** in `packages/apps/cli/package.json` (npm search term, not a claim about the design).
- **Historical text**: `CHANGELOG.md`, `articles/`, completed backlog items, dated memos (`todo/followup/memo-2026-11-28.md`), and test `describe` labels citing a ticket id (`daemon-primary-branch-refresh-command`, `daemon-snapshot-meta-schema`, `parallel-global-daemon-worktree`).
- **Generic Unix wording**: "daemonizing" in `packages/core/src/helpers/execBinary/main.ts`.
- **Files `lean-api` tickets own**: `resolveTargetLumpNames` (dead, but `lean-api/contexts-migrate`'s `expect-test.yml` updates its test) and the "daemon stop" comment in `createWorkflowRuntime/main.ts` (`remove-lifecycle-hooks` and `workflow-once` edit that file).
- **Backlog triage**: items under `keep/` (`daemon-live-meta-subscribe`, `dashboard-v2`, `git-access-heartbeat`, `drop-legacy-lock-json`, `in-process-lock-queue`, `windows-step-job-object`), `IDEAS.yaml` ideas and its `daemon` tag, `bugfixes/todo/runtime-gitignore-edits-block-switch` and `qol/todo/project-local-config-field-layers`: whether each is obsolete, rewritten or kept is a product call outside this umbrella.

## Key decisions

1. **Memory gets two worker files, the daemon files go.** `ontology/worker.md` replaces `ontology/worker-and-daemon.md` (what each worker entity is); `domain/worker.md` replaces `domain/daemon.md` (how the worker behaves). Both point at `completed/orchestration-rearch/requirements.md`, `types.md` and code paths instead of copying them (memory "How to write"). Still-valid rules from `daemon.md` move into them, rewritten for the worker; the rest is dropped.
2. **One canonical owner per worker rule in memory.** Locks in `domain/locks.md`, worktrees in `domain/workspaces.md`, branches and lines in `domain/branch-resolution.md`, config keys in `domain/project-config.md`; `domain/worker.md` links to them and does not repeat them.
3. **"Daemon" survives only for 0.11.** In memory, skills and `AGENTS.md`, the word appears only where the text speaks of migrating from 0.11 (the legacy warning, stopping 0.11 processes). `ontology/worker.md` says so as its vocabulary rule.
4. **Printed strings name the worker.** The lock busy message ends "Wait for it to finish or stop the worker before running again."; `pollUntilPathExists` says "Timed out waiting for <label> at <path>". `setup`'s result field `startedDaemon` becomes `startedWorker` (0.12.0 is unreleased and the field is undocumented).
5. **Dead daemon-era exports are deleted, not renamed**: `utils/lumpLine/`, `utils/installProcessShutdown/`, `isRunLumpLockWaitTimeoutFailure`, `testing/daemonTestEnv.ts` and the `bindDaemonTestEnv` option. Each is checked for callers when the ticket starts; one that gained a caller is renamed instead.
6. **Lands before `lean-api`.** Where a memory file is also in `lean-api/docs`'s `expect.yml`, this umbrella fixes only its daemon and worktree-strategy parts; `lean-api/docs` edits the same file later for the lean config. `lean-api/docs`'s rows for `ontology/workspaces.md` and `domain/workspaces.md` ("drop the checkout / worktree strategy") are done here, so that ticket finds them already true.

## Tickets

| Order | Ticket | Priority | Depends on | Delivers | Requirements |
| --- | --- | --- | --- | --- | --- |
| 1 | `code-leftovers` | 22 | — | Test helper renames, printed strings, comments, `startedWorker`, dead daemon-era utils, Azure script prose | [`tickets/code-leftovers/requirements.md`](tickets/code-leftovers/requirements.md) |
| 2 | `memory-leftovers` | 22 | `code-leftovers` | `ontology/worker.md`, `domain/worker.md`, every other memory line, the two skills, the root `AGENTS.md` | [`tickets/memory-leftovers/requirements.md`](tickets/memory-leftovers/requirements.md) |

`memory-leftovers` comes second so memory names the code as it is after the renames and deletions.

## Overlap with `lean-api`

| File | `lean-api` ticket | This umbrella |
| --- | --- | --- |
| `commands/setup/main.ts` | `agent-config`, `contexts-migrate` | Rename `maybeStartDedicatedDaemon` and `startedDaemon` only |
| `commands/setup/testing/resume.unit.test.ts` | `contexts-migrate`, `remove-lifecycle-hooks` | `startedWorker` assertion only |
| `utils/index.ts` | `contexts` | Two barrel lines removed |
| `AGENTS.md`, `.agents/memory/{ontology/lump,ontology/workspaces,domain/context-sourcing,domain/engine-lifecycle,domain/workspaces,domain/repo-lumps,code-conventions/cli-conventions,writing/website,writing/docs}.md` | `docs` | Daemon and worktree-strategy lines only |

Every overlap is sequential (this umbrella first), so no merge conflict is expected.

## Acceptance criteria

1. `git grep -il daemon -- .agents AGENTS.md` lists only lines about the 0.11 migration; `.agents/memory/domain/daemon.md` and `.agents/memory/ontology/worker-and-daemon.md` no longer exist, and every memory `AGENTS.md` index lists exactly the files of its folder.
2. `git grep -iE 'daemon' -- packages/*/src packages/apps/*/src packages/apps/cli-meta` finds only the KEEP list above.
3. No printed string outside the legacy migration code contains "daemon".
4. `npm run check-types`, the CLI unit suite and `npm run test:e2e:fast` pass.
5. A reader of `ontology/worker.md` and `domain/worker.md` finds the supervisor, orchestrator loops, executor, groups, queues, discovery worktree pool and the 0.11 migration, each with a pointer to its code or to `orchestration-rearch/types.md`.
