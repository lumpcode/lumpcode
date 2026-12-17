# Learnings

## Expected

From `desc.yml`, `requirements.md`, `expect.yml`, `expect-test.yml` and parent decisions 4, 5, 5a, 5f, 6, 7, 10 and 12 (no `testPlan.md`):

- `lumpcode run` in dedicated mode runs on the planner and executor code, whether a worker runs or not. Without the context reservation lock, it refreshes refs (5f) and runs branch discovery in a child process. That child takes a discovery worktree slot through `ensureDiscoveryWorktreeLatest`. Then, under `acquireContextReservationLock` only, it runs orphan recovery (`killExecutionLeftovers`), excludes the contexts of every `queued/` and `running/` file, and checks the branch cap (an error that names the cap and the branches). It picks `branchSuffix` and calls `enqueueClaimed` under its own pid. It then releases the lock and runs `runExecutor({ claim: false })` with trigger `'run'`. It produces at most one LumpExecution. Ctrl-C, SIGTERM and SIGHUP cancel it. It never writes a due item and never loads user code.
- The discovery worktree pool module: slot 0 is the main worktree, slots 1 and up live at `.lumpcode/discovery/<n>/`, and `maxDiscoveryWorktrees` (local.json) sets the count. It keeps the `lumpcode-refreshed` and `lumpcode-last-read` markers, writes the `.git/info/exclude` lines, uses one 15-minute move timeout, and types each failure by stage.
- `getCodeBasePaths` (core) uses `git ls-files -co --exclude-standard`, and the `ignore` dependency goes. `project.json` is read at `origin/<primary>` (`readCommittedProjectJson`, `projectJsonSource: 'originPrimary'`). The scaffolded `.lumpcode/.gitignore` gains `/discovery/`.
- In dedicated mode, `lump-plan`, `lump-status` and `context-status` read through the same child on a slot at the lump's discovery branch.
- Renames: `acquireDiscoveryWorktreeSlotLock({ index })`, `acquireContextReservationLock` / `contextReservationBusy` (`lumpRunId` dropped), `ProcessOwner`, and the queue `'due'`. The lock `fail` / `wait` split goes (`lockMode`, `isRunLumpWorkspacePathBusyFailure`).
- Tests: every file in `expect-test.yml`, the E2E files included.

## Landed

Working-tree change (the marker commit does not exist yet).

- **core**: `helpers/getCodeBasePaths/main.ts` (git listing; tracked files deleted from the tree are dropped with `ls-files -d`; a nested repo is one directory entry) and its `unit.test.ts`. `package.json` and `package-lock.json` drop `ignore`. The scan-error expectation in `helpers/getToDoContextList/unit.test.ts` is updated.
- **CLI renames**: `utils/workerLocks`, `utils/workerPaths`, `utils/fileQueue`, `utils/trackExecutorLeftovers`, `utils/runExecutor`, and their tests.
- **Types and config**: `types/BranchDiscovery.ts`, `types/index.ts`, `types/ResolvedProjectLocalConfig.ts`, `types/LocalJsonConfig.ts`, `utils/projectLocalConfigSchema`, `schemas/localConfig.schema.json`, `utils/readProjectLocalConfig`, the new `utils/readCommittedProjectJson`, and `utils/scaffoldLumpcodeProject`.
- **New utils**: `ensureDiscoveryWorktreeLatest`, `discoverBranch` (`discoverBranch` and `inspectBranch`), `spawnBranchDiscovery` (`spawnBranchDiscovery`, `spawnBranchInspection`, `inspectLumpOnDiscoveryBranch`), `planIndependentLumpExecution`, and `runIndependentLumpExecution`. The `branch-discovery` entry and a `pipeOutput` spawn option go in `internalEntry`. `utils/index.ts` exports the new utils.
- **Changed utils**: `countOpenLumpBranches` (`extraBranchNames`, new `listOpenLumpBranches`). `planLumpFromJsConfig` and `resolveProjectExecutionContext` take an optional resolved `localConfig`. `buildContextStatusRecord` takes an optional `globalConfigFolderPath`. `installRunAbortHandlers` handles SIGHUP. `runExecutor` reads `project.json` at `origin/<primary>`.
- **Commands**: `run` (the dedicated path is `runIndependentLumpExecution`, injectable; no preload, no switch-back, no `workspacePathBusy`), `setup` (dedicated first run), `lump-plan`, `lump-status`, `context-status` (dedicated mode reads through an injectable `runBranchInspection`).
- **Removed split**: `runLumpFromLumpName`, `runLumpFromJsConfig/{main,withWorkspaceLockHooks,failures}.ts`, `launchStartDaemon/runForeground.ts` (its `lockMode` argument), and the `fail`-mode tests.
- **Tests**: every file in `expect-test.yml`, plus `testing/inProcessBranchInspection.ts` and updates to `lump-plan/{authoringPackages,workflow}.unit.test.ts`, `lump-create/unit.test.ts`, `setup/testing/resume.unit.test.ts`, `jsConfigToRunLumpInput/testing/dynamicDiscoveryBranch.unit.test.ts`, `internalEntry/unit.test.ts` and `e2e/multi-base-branches.test.ts`.
- **Docs and repo**: `DOCS/config/lump.md` (with the cap reached, `run` errors) and `DOCS/config/local.md` (`maxDiscoveryWorktrees`). This repo's `.lumpcode/.gitignore` gains `/discovery/`.
- **Results**: `npm run check-types` passes. Core (286), recipes (153) and every E2E file (59 tests, `discovery-pool-scenarios` and `run-scenarios` included) pass against the rebuilt bundle. CLI unit and integration: 1636 of 1637 pass. The failure is `setup` "walks shared TypeScript, cli-commits the allowlist…". The executor ticket already recorded it as failing on the untouched base commit.

## Gap

- **Extra fields on the `types.md` shapes**:
  - `DiscoveredLine` has `discoveryRuleIndex`, used for ties in rule order (decision 12). It also has `numberOfContextsPerBranch` and `maximumNumberOfConcurrentBranches`, because the planner loads no config.
  - `BranchDiscoveryLines` has `skipped`: disabled, or not a discovery branch.
  - `BranchInspectInput` is `{ branch, explicitBranch, lumpName, read }`. With no `--discoveryBranch`, the child starts at the primary branch. It answers `redirect` when the lump's first exact rule is another branch, and the caller asks once more there.
  - `BranchInspectResult` carries `plan`, `record` and `authoringPackages`. `lump-plan` takes the authoring list from the child, because it is recorded in the process that loaded the config.
- **Candidate branches for `run`** are the watched branches (`primaryBranches` expanded) where `.lumpcode/lumps/<lump>` exists at `origin/<b>` (`ls-tree`). One child runs per branch, one after another, not in parallel. As a result, `run` and the inspection commands need the lump committed and pushed. `RUN-MDB-S1` now commits its lump on `ver/0.0.9`.
- **Cap check order**: the cap is checked after the pick, and only when a context can run. Nothing to do wins over the cap error.
- **"Without a live worker"**: no worker liveness check exists yet (that comes with the supervisor). A context reserved by any queued LumpExecution is named with `lumpcode cancel <id>`.
- **`lump-status` in dedicated mode** lists lumps from `git ls-tree origin/<primary> .lumpcode/lumps`. It writes each record into the main worktree's ignored `contextStatusRecord.json`. The record itself is computed in the child.
- **Pool details not set by the spec**:
  - On a tie in last read, the main worktree is chosen last.
  - `run` waits up to 16 minutes for a slot: the move timeout plus 1 minute.
  - The move timeout (or an abort) stops the move: it kills `refreshCommand`, then waits up to 30 s (`MOVE_STOP_GRACE_MS`) for the move to settle before the slot is freed. A hung git command is not killed.
  - Untracked files survive a move, as decision 5 implies ("no `git clean`"). Only tracked changes are discarded.
- **Line counts over the estimates**:
  - `discoverBranch` is +316 vs +150, because it carries `inspectBranch`, the redirect and the warning capture.
  - `spawnBranchDiscovery` is +179 vs +80, with the inspection helper.
  - `lump-status` is +106 vs +30, with the `ls-tree` listing.
  - `ensureDiscoveryWorktreeLatest` is +310 vs +260, and `runIndependentLumpExecution` is +182 vs +150.
  - `run/unit.test.ts` is −405/+146 vs −200/+110.
- **Files outside `expect.yml`**: the unexpected changes are listed in Landed (SIGHUP, `runExecutor`, the `localConfig` options, the doc lines, the test helpers and fixtures).
- **`ignore` stays in `package-lock.json`**: other packages still depend on it. Only core's entry goes.

## Adjustments

- **`local.json` `disabled` never applies to a manual `run`**. The docs say so, and an earlier draft disabled every trigger. The child now skips only the scheduled (non-`run`) triggers.
- **`run --json` sends warnings to stderr**: the dedicated run's logger does this in `--json` mode (the CLI logger drops warnings there). Warnings relayed from the child, such as authoring-version warnings, still reach the operator.
- **Ctrl-C in E2E**: the `bin/lumpcode.js` launcher does not relay signals. `RUN-S11` spawns the run detached and sends SIGINT to its process group, as a terminal does.
- **Branch discovery under Vitest**: `process.argv[1]` is the test pool, not the CLI bundle. So command unit tests inject `runIndependentLumpExecution` or `runBranchInspection` (`inProcessBranchInspection`, which runs `inspectBranch` on the test tree through a `tree` option). Tests that cover the real child are E2E.
- **Tests that list files now need a repo**: `getCodeBasePaths` needs a git repository, so tests that built non-git temp dirs now run `git init` (`dynamicDiscoveryBranch`).

## Review fixes

Found in the PR review and fixed before merge (parent decision 5a gained two rules for the first two):

- **Two processes, one branch no slot holds**: both could pick different slots and the second `git worktree add` or `switch` failed because the branch was checked out elsewhere. Under the git lock, the move now checks `git worktree list --porcelain` first. If another pool slot holds the branch, it releases its slot and picks again (it lands on the holder). A holder outside the pool fails at stage `reset`. Cause: the spec stated the invariant (one branch, one slot) without the mechanism.
- **A move stops before its slot is freed**: on timeout, the slot lock was released while git could still run in the folder. The move is now aborted and awaited (see Pool details). Cause: an agent error.
- **Signals in the branch discovery child**: SIGTERM, SIGINT and SIGHUP abort the move through an `AbortSignal`, and the child exits 130 ("branch discovery stopped by a signal"), forced after 45 s. The parent's abort listener is removed on `'error'`, and an already aborted signal kills at once. Cause: the spec did not say what an abort during discovery does.
- **UTF-8 from the child**: stdout and stderr are decoded with `setEncoding('utf8')`, so a multi-byte character split across chunks no longer breaks the JSON result. Cause: an agent error.
- **Windows**: native Windows left the CI matrix (WSL 2 runs as Linux). `RUN-S11` and `POOL-S1` hit cmd.exe quoting. The parked item `keep/remove-windows-specifics` lists what to remove and the `runRefreshCommand` quoting fix. The orchestrator `expect-test.yml` gained the concurrent batch and `run` case.
