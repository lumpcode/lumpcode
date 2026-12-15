# Learnings

## Expected

From `desc.yml`, `requirements.md`, `expect.yml`, `expect-test.yml` and the parent decisions 1b, 5b to 5d, 5g and 6a:

- One short-lived executor process per LumpExecution. It claims its own `queued/` file. It refreshes refs and calls `claimExecutionWorktreePath` with no lock held. Then it runs `git worktree add --detach --lock --reason <json>` in one call under the git lock, at `.lumpcode/worktrees/lump/<lump>/<branchSuffix>/`. Next come `envFiles`, `refreshCommand`, config and context sourcing loaded in the worktree with `trigger`, and validation of the reserved contexts. It then runs `switch -C` under the git lock, a second `refreshCommand`, the workflow and the push. It removes the worktree and the local `lump/…` branch before `complete`, on every exit path.
- `ExecutorLeftovers` in the executor's own `running/` file. `killExecutionLeftovers` (start-id-checked kills; removes the worktree only when its lock names the dead run). `claimExecutionWorktreePath`.
- Internal entry `LUMPCODE_INTERNAL_ENTRY=executor`, checked in `main.ts` before Commander. No CLI command.
- `trigger: 'cron' | 'run'` in core `GetContextListFnInput` and in the CLI `ContextMatchFn` input. `RunLumpInput.contextNames`, with `droppedContexts` in the result.
- `envFiles` config, `worker.log` with the prefix `executor <id>`, transcripts named `<lumpExecutionId>.log`.
- Fixed `branchSuffix` (no multi-context hash). `workspaceStrategy` and the checkout flavor dropped from the run path. `makeLockedRefreshRemoteTrackingRefsFn` replaced by `refreshRemoteTrackingRefs`.

## Landed

Working-tree change (marker commit not created yet).

- **core**: `types/GetContextListFn.ts` (`LumpTrigger`, `trigger`). `helpers/getToDoContextList/main.ts` (`trigger`, new `getReservedContextList`, `DroppedContext`). `usages/runLump/main.ts` (`contextNames`, `trigger`, `result.droppedContexts`).
- **CLI types and config**: `types/LumpExecution.ts`, `types/{GetContextListFn,ContextMatchFn,ResolvedProjectLocalConfig,ProjectJsonConfig,LocalJsonConfig,index}.ts`, `utils/projectLocalConfigSchema`, `utils/readProjectLocalConfig` (`envFiles` in `SHARED_KEYS`), both JSON schemas.
- **New CLI utils**: `executionQueue`, `workerLog`, `executionWorktree`, `killExecutionLeftovers`, `claimExecutionWorktreePath`, `copyEnvFiles`, `runRefreshCommand`, `trackExecutorLeftovers`, `runExecutor`, `internalEntry`. Also `workerPaths.workerLogFilePath` and the `main.ts` internal-entry check.
- **Changed**: `lumpBranchName` (`lumpExecutionBranchSuffix`; `contextListBranchSuffix` deleted), `jsConfigToRunLumpInput`, `makeLumpWorkspaceFns` (`makeCheckoutWorkspaceFns` removed, execution-worktree flavor added), `composeLumpWorkspaceFns`, `runLumpFromJsConfig` and `withWorkspaceLockHooks`, `runLumpFromLumpName`, `planLumpFromJsConfig`, `lumpTranscriptFilePath`, `discoverDedicatedLumpsForScanBranch`, `getContextStatus`, `buildContextStatusRecord`, `scoreDedicatedLumpLine`, `getLumpWorktreePath` (now delegates to `executionWorktreePath`).
- **Deleted**: `makeLockedRefreshRemoteTrackingRefsFn`.
- **Tests**: every file in `expect-test.yml`, plus `src/testing/executorProject.ts` (a shared fixture: real repo, bare remote, committed lump, queue) and `e2e/harness/gitHelpers.ts`.
- **Results**: core (281), recipes (153), CLI unit and integration (1591 of 1594) and `npm run check-types` pass. `e2e/executor-scenarios.test.ts` passes against the built bundle. The three CLI failures:
  - The two `lump-plan` repo-lump tests need `@lumpcode/recipes` built. They pass after `npm run build -w=@lumpcode/recipes`.
  - `setup` "walks shared TypeScript…" also fails on an untouched checkout of the base commit, so the failure predates this change.

## Gap

- **No `lumpcode execute <id>` command.** `expect-test.yml` names one for the E2E, but `requirements.md` and parent decision 1b say there is no CLI command. The E2E starts the bundle through `spawnInternalEntry` instead.
- **`killDaemonLeftovers`, `readDaemonMeta`, `runLumpFromJsConfig`, `runLumpFromLumpName` and `planLumpFromJsConfig` stay.** The daemon, `run` and `lump-plan` still call them, as `expect.yml` allows. `workspaceStrategy` stays in config, the daemon and `branchWorkspacePath`. The run path always uses `'worktree'`, which is now the only dedicated flavor, so a `checkout` setting is ignored there.
- **Daemon trigger.** The legacy daemon path passes `trigger: 'cron'` (`scoreDedicatedLumpLine`, and `runLumpFromJsConfig` when `daemonRunTelemetry` is set). Every other caller passes `'run'`.
- **`WorkflowInput.projectRoot` is the execution worktree in the executor, not the main worktree as decision 5d says.** Core uses one `projectRoot` both for `codeBasePaths`/status and for the workflow input, so splitting them needs a core change. `keepHistory` and transcripts do write to the main worktree.
- **The executor reads `project.json` and `local.json` from the main worktree's disk, not with `git show origin/<primary>`.** That reading belongs to `independent-run` / `orchestrator`.
- **`copyEnvFiles` does not use picomatch.** It uses a small built-in glob matcher (`**`, `*`, `?`, `[...]`, non-nested `{a,b}`), so no dependency is added.
- **Extra pieces not in `expect.yml`:**
  - `findExecutionWorktree` and `cUnquote` exported from `executionWorktree`.
  - A `label` option on `runRefreshCommand`, so the discovery log lines stay unchanged.
  - The executor also calls `git worktree prune` when it finds an unlisted folder.
- **Size.** Line counts run over the estimates for the new utils: `executionWorktree` +212 vs +140, `copyEnvFiles` +108 vs +80, `internalEntry` +157 vs +110. `runExecutor` matches (+290 vs +330). Removals are smaller than estimated, because the legacy paths stay.
- **Docs.** `envFiles` has no `DOCS/` page yet; `migration-and-docs` covers that.

## Adjustments

- **Commit `.lumpcode/.cache/` and `.lumpcode/.types/` in `.gitignore`.** Loading a TypeScript lump appends those lines to `.gitignore` in the tree it loads from. In an execution worktree that dirties a tracked file, and `git switch -C` then refuses ("local changes would be overwritten"). The test fixture commits both lines; real projects need them committed (the scaffold or `migration-and-docs` should make sure).
- **Strip the test runner's environment from executor children in E2E.** A child spawned with the Vitest environment (`VITEST` set) takes `resolveImportable`'s test branch and cannot import the transpiled config. The E2E passes `subprocessEnv` (as the harness does for the CLI). A real dispatcher has no such variables.
- **`runInternalEntry` deletes `LUMPCODE_INTERNAL_ENTRY` from its own environment.** Without that, agent and `refreshCommand` children that call `lumpcode` would start an internal entry instead of the CLI.
- **`killExecutionLeftovers` also kills a group whose leader is dead but whose members are alive.** A pid that is still some group's id is never reused, so this is safe.
