# Learnings

## Expected

`requirements.md` (goals 1–8), `expect.yml` and `expect-test.yml` of `migration-and-docs`, under the parent `orchestration-rearch` contract (decisions 14 and 17, "What is removed"):

- `start`, `worker-status` and `worker-log` warn once when `origin/<primary>` has a non-empty `.lumpcode/daemons/` and no group. Removed commands and options fail before parsing and name their replacement, including `start --foreground` ("`start`, then `worker-log`"). There are no aliases.
- A local.json `workspaceStrategy` is accepted, warned about once, and ignored. The resolved config has no `workspaceStrategy`.
- `setup` and `project-setup` scaffold `.lumpcode/groups/global.json` (the primary branch, every 5 minutes) and `/discovery/` in `.gitignore`. `setup` asks no workspace-strategy question. In dedicated mode, `setup` pushes an edit made after "Plan has no contexts" before the first run.
- Docs (DOCS/, READMEs, `llms.txt`), the website (`groupConfig.schema.json` published, `daemonConfig` retired, `install-prompt.md`), the `lumpcode` skill and the Hetzner script describe the worker as built. `migrate-0-12.md` gets a "Daemons become groups" section with an agent prompt.
- This repo: `project.json` gets `envFiles` and `refreshCommand: npm install && npm run build && npm cache verify`, the template drops `copyEnvFiles` and `npm ci`, and `daemons/main.json` becomes `groups/main.json`.
- The 0.11 leftovers are deleted (`stopDaemon` … `DaemonRunTelemetry`, the per-daemon log trimming, `makeWorktreeWorkspaceFns`). `lump-plan` then shows the execution-worktree setup.
- Tests: a migration E2E, an opt-in repo-self E2E, unit tests for the warning, removed names, `workspaceStrategy`, scaffold, setup and project-setup, and the repo template test.

## Landed

The working tree. The marker commit does not exist yet.

**CLI, new**
- `utils/legacyDaemonConfigWarning/` and `utils/removedCliNames/`, each with `main.ts`, `index.ts` and `unit.test.ts`.

**CLI, changed**
- `main.ts`: checks `removedCliNameMessage` before Commander. Exit code 1; a JSON envelope with `--json`.
- Commands: `start`, `worker-status` and `worker-log` print the warning. `start` takes its removed options from `REMOVED_CLI_OPTIONS`.
- `consts.ts`: `DEFAULT_GROUP_CRON`, `LEGACY_DAEMON_STOP_WAIT_MS`.
- `groupConfig` and `orchestratorTick` use the shared default cron.
- `projectLocalConfigSchema`, `readLocalConfig` (new `onIgnoredKey`) and `readProjectLocalConfig` (`WORKSPACE_STRATEGY_REMOVED_WARNING`, once per process, to the logger or stderr). The types `LocalJsonConfig`, `ResolvedProjectLocalConfig` and `WorkspaceStrategy` change with them, as do `resolveProjectExecutionContext`, `branchWorkspacePath` and `withWorkspaceLockHooks`.
- `scaffoldLumpcodeProject`: `GLOBAL_GROUP_RELATIVE_PATH` and `globalGroupConfig`.
- `commands/setup/main.ts`:
  - no strategy or `maxParallelRun` prompt;
  - a group note;
  - `.lumpcode/groups/` in the commit allowlist;
  - a dedicated `commitPush` ("Edit <lump>") after an empty plan;
  - `writeMergedLocalJson` drops `workspaceStrategy`.
- `commands/project-setup/main.ts`.
- `legacyDaemonProcesses`: inlines the pid read, the SIGTERM wait and the tree kill.
- `retainLumpcodeLogs`: no per-daemon trimming and no `trimLogInPlace`.
- `makeLumpWorkspaceFns`: dedicated mode is always the execution-worktree switch; `projectBaseBranch` and `lumpBaseBranch` inputs are dropped.
- `jsConfigToRunLumpInput`, `runLumpFromJsConfig` and `runLumpFromLumpName` lose the telemetry and the too-many-branches check. `evaluateTooManyOpenBranchesSkip.ts` now owns its type.

**CLI, deleted folders**
`stopDaemon`, `supervisorPaths`, `readDaemonMeta`, `readDaemonPidIfAlive`, `resolveDaemonPaths`, `killDaemonLeftovers`, `daemonSchedulerFiles`, `startDaemonDesired`, `listRunningProjectDaemons`, `resolveDaemonCommandScope`, `daemonFileBaseName`, `daemonsDirPath`, and `schemas/daemonConfig.schema.json`.

**Schemas**
`localConfig.schema.json` (no `workspaceStrategy`; descriptions speak of the worker) and `projectConfig.schema.json`.

**Tests**
- New: `e2e/migration-scenarios.test.ts` (M1–M4) and `e2e/repo-self-worker.test.ts` (opt-in).
- Updated:
  - `e2e/harness/createE2eProject.ts` (no default `workspaceStrategy`);
  - `e2e/run-scenarios.test.ts` (RUN-S3 renamed);
  - unit tests of `start`, `stop`, `project-setup` and `setup` (general, resume, jsTsStubs);
  - `readLocalConfig`, `readProjectLocalConfig`, `scaffoldLumpcodeProject`, `retainLumpcodeLogs`, `makeLumpWorkspaceFns`, `branchWorkspacePath`, `jsConfigToRunLumpInput` (general, postWorkspaceHooks, testHelpers), `runLumpFromLumpName`, `startWorker` integration;
  - fixture cleanups in `applyLumpConfigDefaults`, `resolveEffectiveDiscoveryBranch`, `localConfigFingerprint`, `resolveInspectBaseBranch`, `expandPrimaryBranches` and `ensurePresetCommandsInstalled`.

**Docs**
- DOCS: `config/groups.md` (new) replaces `config/daemons.md` (deleted).
- `reference/migrate-0-12.md` has a "Daemons become groups" section with stop-once, the conversion, the global group, the agent prompt, removed commands, own worktrees, preparation in `project.json`, dedicated `run` hooks, and Windows / WSL 2.
- Also updated:
  - `reference/`: `commands.md`, `troubleshooting.md`, `migrate-0-11.md`;
  - `start/`: `worker.md`, `run.md` (canonical "The worker's worktrees" and "Files a run reads" sections), `terms.md`, `observe.md`, `first-pr.md`;
  - `config/`: `local.md`, `project.md`, `lump.md`, `advanced.md`, `types.md`;
  - `author/agents.md`, `examples/building-blocks.md`, `examples/pipelines.md`, `DOCS/README.md`;
  - the READMEs of cli, cli-types and core.

**Website**
`nuxt.config.ts`, `docsNav.ts` (with the redirect), `site.ts`, `docsSearch.ts`, `install-prompt.md`, `generateSeoFiles.ts`, `README.md`, `installPrompt.unit.test.ts`, `installPromptDryRun.unit.test.ts`, and `.github/workflows/deploy-website.yml`.

**Skill**
`.agents/skills/lumpcode/SKILL.md`, plus one line of `.agents/skills/write-tickets/SKILL.md`.

**This repo**
`.lumpcode/project.json`, `.lumpcode/groups/main.json` (new), `.lumpcode/daemons/main.json` (deleted), `.lumpcode/templates/main.ts`, `.lumpcode/.gitignore` (adds `/.types/`; `/discovery/` was already there), `scripts/repo-template.unit.test.mjs` and `scripts/hetzner-daemon-vm/deploy.mjs`.

## Gap

- **Removed-name map.** `removedCliNames` also maps `restart --daemonId`, `start --lumpName` and `transcript --stamp` (→ `--execution`). The docs name them; the ticket listed only the others.
- **`--superviseOnly`.** It now says "commit a group", as the ticket says. Before, `start` named `lumpcode start`.
- **`evaluateTooManyOpenBranchesSkip` stays.** `lump-plan` (`planLumpFromJsConfig`) still uses it. Only its call in `runLumpFromJsConfig` goes, with the variant of `RunLumpFromJsConfigSuccess` that it produced.
- **`daemonsDirPath` deleted too.** The parent's "What is removed" lists it; this ticket's list did not.
- **Warning channel.** `start` prints the daemon-config warning among its messages; `worker-status` and `worker-log` print it on stderr, so `--json` and followed output stay clean.
- **`setup` asks less.** It no longer asks for `maxParallelRun` (it was asked only with the `worktree` strategy). It adds `.lumpcode/groups/` to its commit allowlist, so the global group is pushed with the first commit.
- **`repo-self-worker.test.ts` reads `HEAD`.** It builds the worktree from `HEAD`, so it checks this stage only once this stage is committed.
- **`daemon` stays in a few places:**
  - links into the migration section (`commands.md`, `troubleshooting.md`);
  - the `/docs/config/daemons` redirect;
  - the search alias;
  - the 0.11 migration page;
  - the `hetzner-daemon-vm` folder and state names, kept on purpose;
  - internal test helper names (`createDaemonCommandTestProject`, `daemonTestEnv`).
- **Line counts.** Most files are near their estimates. The deletions are larger than estimated because their unit tests went too (about 2,600 lines across 13 folders). The setup tests and the migration E2E (138 lines, estimated 220) differ from their estimates.

## Adjustments

- **No setup prompt for a resumed project.** `setup` writes the global group only through the scaffold. A resumed project (`.lumpcode/` present) gets no group prompt; the migration section covers existing repos.
- **`envFiles` and `refreshCommand` read at `origin/<primary>`.** `envFiles` and `refreshCommand` come from `origin/<primary>`, so this repo's lumps run without template preparation only once the new `project.json` is pushed to `dev`. The migration section says so for users.

## Review

**Problem found and fixed**

- **The `workspaceStrategy` warning landed raw in `worker.log`, once per worker process.** *Cause: implementation error.* Without a logger, `readProjectLocalConfig` wrote `Warning: …` to stderr. In a worker process, stderr goes to `worker.log` (`spawnInternalEntry` `logPath`), so that line had no timestamp and no process prefix (decision 15). It was written by the supervisor, by the orchestrator and by every executor, so once per LumpExecution. `worker-log --process` and `--execution` could never show it. A branch discovery child's stderr went into its failure detail instead.
  - **Fix:** `runInternalEntry` calls the new `silenceConfigWarningsOnStderr()`. Without a logger, a worker process then drops the warning and does not mark it as warned. `runOrchestrator` reads the config at `origin/<primary>` with its `worker.log` logger, so the worker logs the warning once, as `[orchestrator]`. `start`, `run` and the other commands still print it on stderr.
  - **Test:** `readProjectLocalConfig/unit.test.ts` M6c fails without the fix. It runs `runInternalEntry` (the worker processes' real first step), checks that a read without a logger writes nothing to stderr, then that a read with a logger warns once.

**Spec gap, not changed**

- **`setup` on a repo that already has daemons.** The parent's acceptance criterion says "a repo with daemons and no group: … `setup` adds the global group". `setup` writes the group only through the scaffold. On a repo with `local.json` and a lump, it stops at "Already set up". The migration section, the `start` / `worker-status` / `worker-log` warning and its agent prompt cover these repos, so the change is consistent with decision 17 ("no conversion command"). Writing a `global` group next to daemon files would also widen what runs before the user converts their filters. A later ticket could have `setup` offer the group when `.lumpcode/groups/` is empty.

**Checked and sound**

- Kill or crash: the legacy daemon warning, the removed names and the scaffold are stateless reads or create-only writes. If `setup`'s "Edit <lump>" `commitPush` is killed between the commit and the push, an unpushed commit stays, and `run` plans from origin as documented. Nothing runs twice.
- Interleaving: `legacyDaemonConfigWarning` reads `origin/<primary>` with `git ls-tree`, never the main worktree, which a worker moves. An unreadable ref gives no warning, not a throw (unit tests cover pushed, disk-only and removed-on-origin daemon files).
- Removed names: checked before Commander, exit 1, a JSON envelope with `--json`, no aliases. `start --foreground` names "`start`, then `worker-log`". Tested by unit tests and E2E M2.
- `worker-status --json` and `worker-log` stay clean: the warning goes to stderr (E2E M1 parses the JSON).
- `workspaceStrategy` with any value is accepted, stripped from the resolved config and ignored. Shared `run` keeps the checkout and dedicated mode always uses the execution worktree (`branchWorkspacePath`, `makeLumpWorkspaceFns`).
- `lump-plan` in dedicated mode prints the execution-worktree `git switch -C`, the setup an executor runs. No 0.11 `worktree add` path is left.
- Removing `evaluateTooManyOpenBranchesSkip` from `runLumpFromJsConfig` changes no behavior. It returned early in shared mode, the only mode that still reaches it; dedicated `run` checks the cap under the reservation lock (decision 7).
- `legacyDaemonProcesses` inlines the 0.11 stop with the same semantics: a live pid, SIGTERM, the 0.11 wait, then a tree kill.
- Setup in dedicated mode pushes the edit before planning again, and the main worktree holds no uncommitted lump edit when `runIndependentLumpExecution` starts. The unit test checks `origin/main` and `git status` at the first run.
- Scaffold: `groups/global.json` uses the primary branch and `*/5 * * * *`, the `.gitignore` has `/discovery/`, and `local.json` has no `workspaceStrategy`. `.lumpcode/groups/` is in setup's commit allowlist.
- This repo: `project.json` has `envFiles` and `refreshCommand` with `npm install`, the template has no `copyEnvFiles` and no `npm ci`, and `groups/main.json` is equivalent to the old daemon (repo-template test).
- Docs: no page outside the migration pages mentions daemons. The only remaining mentions are the website redirect and the search alias. The migration section covers every item of goal 2, including WSL 2, hook relative paths, linked worktrees, the branch widening, and the dedicated main worktree.
- Verification: `npm run check-types` passes; the CLI unit suite passes (1488 tests); the repo-template and website SEO tests pass. The E2E (migration M1 to M4) was not run in this review.
