# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect.yml` (no `testPlan.md`; `stages: [impl]`, text only), under the parent `worker-leftovers/requirements.md` (decisions 1 to 3 and 6, the KEEP list):

- `ontology/worker.md` and `domain/worker.md` replace `ontology/worker-and-daemon.md` and `domain/daemon.md`. Each entity or rule comes with its code path. `domain/worker.md` links to `locks.md`, `workspaces.md`, `branch-resolution.md` and `project-config.md` instead of repeating them.
- The daemon parts of about twenty other memory files are rewritten for the worker.
- The two project skills, the root `AGENTS.md` and the `followup/docs` `desc.yml` pointer are updated.
- The "Groups replace daemons" learned preference moves into `ontology/worker.md`.
- "Daemon" stays only for the 0.11 migration.

## Landed

The marker commit does not exist yet, so this is the working tree:

- New: `.agents/memory/ontology/worker.md` (23 lines, estimate +22) and `.agents/memory/domain/worker.md` (36 lines, estimate +30).
- Deleted: `.agents/memory/ontology/worker-and-daemon.md`, `.agents/memory/domain/daemon.md`.
- Indexes: `.agents/memory/AGENTS.md`, `ontology/AGENTS.md`, `domain/AGENTS.md`.
- Ontology: `branches.md`, `project.md`, `workspaces.md`, `lump.md`.
- Domain:
  - `branch-resolution.md`, `context-sourcing.md`, `engine-lifecycle.md`, `project-config.md`, `repo-lumps.md`.
  - `locks.md` (−13 +11) is rewritten around the worker's locks and their order.
  - `workspaces.md` (−8 +9) covers execution worktrees, the discovery pool and `envFiles`.
- Code conventions: `build-and-release.md`, `cli-conventions.md`, `code-style.md`, `testing.md`.
- Writing: `articles.md`, `docs.md`, `website.md`.
- Skills: `.agents/skills/find-cli-abstractions/SKILL.md`, `.agents/skills/write-requirements/SKILL.md`.
- Root `AGENTS.md` (−5 +4) and `.lumpcode/lumps/backlog/backlogItems/todo/followup/tickets/docs/desc.yml` (−1 +1).

Checks:

- `git grep -i daemon` (untracked files included) returns only 0.11 lines: the vocabulary rule, the migration bullet, the group bullet, the VM script names and the `/docs/config/daemons` redirect.
- The token grep returns only `workspaceStrategy` in `project-config.md`.
- Each memory `AGENTS.md` lists exactly its folder's files.
- Every `utils/` and `types/` path named in the two worker files exists.
- `scripts/explanation-workflow.unit.test.mjs`, which reads memory paths, passes.

## Gap

- **Cross-lump `dependsOnContexts` base-branch warning dropped, not rewritten.** `requirements.md` listed it as a still-valid rule. No code warns when `otherLump.baseBranch !== thisLump.baseBranch` any more; it went with the daemon code. `domain/worker.md` leaves it out instead of stating a rule the code does not have.
- **Lines fixed outside the listed changes, to meet the daemon grep criterion:**
  - `writing/website.md`: the "Config sidebar order" (now Groups), the daemon versus worker vocabulary and the `/docs/config/daemons` page note, "dedicated daemon" in the operator words, and the `supervise` docs rule.
  - `domain/engine-lifecycle.md`: the step-isolation bullet now points at `ExecutorLeftovers` / `killExecutionLeftovers` instead of daemon meta and `killDaemonLeftovers`.
- **`domain/locks.md`, `drop-legacy-lock-json`:** the v0.10.x bullet stays. `workspaceFileLock` still writes `<pathHash>.lock.json` for path locks (shared `run`'s `workspacePathLock`, `gitCommonDirLock`); the worker's folder locks skip it. The bullet now says so.
- **`domain/engine-lifecycle.md`, all-`toDo` fallback:** core `getToDoContextList` still falls back to all-`toDo` on a refresh failure (shared `run`, `lump-plan`). The file says this, and says the worker never falls back.
- **`domain/workspaces.md`:** the `maximumNumberOfConcurrentBranches` bullet and the `clean` bullet (refresh first, no preflight) were rewritten too, because they named `runLumpFromJsConfig` phase 1 and `runProjectPreflight`.
- **Line counts:** the two new files are a little over their estimates (+23 vs +22, +36 vs +30). The rest is within one or two lines.

## Review

Problem found:

- **`domain/worker.md` named the wrong callers of `killExecutionLeftovers`** (implementation error). It listed "the supervisor, `claimExecutionWorktreePath`, `run` and `start`, the executor on a clean stop". `start` and `runExecutor` never call it. It is called by orphan recovery: the planner (`utils/orchestratorPlanner`), the dispatcher (`utils/orchestratorDispatcher`), `lumpcode run` (`utils/planIndependentLumpExecution`), and the supervisor at its start (`recoverExecutionOrphans` in `utils/lumpExecutionPlanning`). The supervisor pass (`utils/cleanupWorkerLeftovers`) and `utils/claimExecutionWorktreePath` call it too. Fix: the line now names those callers. No test, because the change is text only (`stages: [impl]`). The check is `grep -rn killExecutionLeftovers packages/apps/cli/src`.

Checked and sound:

- Kill -9, races, signals: the change is text only and adds no runtime guarantee. The lock order in `locks.md` (context reservation, then slot, then git common-dir; `killExecutionLeftovers` never called holding the git lock) matches `utils/workerLocks` and `utils/killExecutionLeftovers/main.ts:30-37`.
- Code breaking a new rule: none. The memory states existing behavior. The names it gives were checked against the code: lock folders and modes, `git-common-dir-locks`, `MINIMUM_GIT_VERSION` 2.33, the supervisor backoff (5 s to 5 min, healthy after 10 min), the 30 s SIGTERM wait, the 30 s tick, the 60 s branch-ready delay, 5 start failures in the dispatcher, weights 1 to 10 reduced by their gcd, `maxDiscoveryWorktrees` defaulting to `maxParallelRun`, the `sharedModeNoWorker` guard in `start` / `restart` / `dashboard`, the `legacyDaemonConfigWarning` callers (`start`, `worker-status`, `worker-log`), and the options of `worker-log`, `transcript`, `cancel` and `restart`.
- Tests: no product test is needed (`stages: [impl]`). `npm run test:scripts` passes 37 of 37, `explanation-workflow` included.
- Code paths: every `utils/`, `types/` and `schemas/` path in `ontology/worker.md` and `domain/worker.md` exists. So does every util named in the rewritten domain files.
- Acceptance greps: `daemon` remains only in 0.11 lines (the vocabulary rule, the migration bullet, the group bullet, the VM script names, the `/docs/config/daemons` redirect). The token grep returns only `workspaceStrategy` in `project-config.md`. Each memory `AGENTS.md` lists exactly its folder's files.
- Ambiguity, the cross-lump `dependsOnContexts` base-branch warning: the spec listed it as still valid, but no code in the CLI or core warns about it any more. Dropping it rather than stating a rule the code lacks follows the parent's "memory states the worker as built". This is a spec gap, correctly resolved.
- Scope: the extra edits (`website.md`, `engine-lifecycle.md` step isolation, the `workspaces.md` cap and `clean` bullets) were needed to meet the daemon and preflight criteria. They stay within decision 6 (daemon and strategy lines only). No rule is stated twice: `domain/worker.md` links to `locks.md`, `workspaces.md`, `branch-resolution.md` and `project-config.md`.
