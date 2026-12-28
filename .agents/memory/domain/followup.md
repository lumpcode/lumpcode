# Followup

The lump's third work function (`followup` in `LumpJsConfig`; types in `packages/core/src/types/Followup.ts`). Canonical user doc: `packages/apps/cli/DOCS/author/followups.md`. Contract: the `followup` umbrella's `requirements.md` under `.lumpcode/lumps/backlog/backlogItems/` (`todo/` or `completed/`). Pattern it must keep buildable: `backlogItems/keep/coordinator-lump/pattern.md`.

### Start & identity
- **One per dedicated run** (`LumpExecution`), id = the run's `le-…` id. Spawned by `handoverFollowupBestEffort` (`packages/apps/cli/src/utils/runExecutor/handover.ts`) when the lump has a `followup`, ≥1 context ran and every one ended `pushed` or `notPushed`, the run was not aborted, and not on Windows (warns). Keyed off `contextResults`, not `LumpExecutionResult.status`: an all-`push: false` run still spawns one with `branch: undefined`.
- **Never in shared mode** (`runLumpFromJsConfig` warns once). Dedicated `lumpcode run` with no live supervisor warns that nothing relaunches or auto-closes it.
- **Record**: `~/.lumpcode/workers/<project>/followups/<id>.json` (`utils/followupRegistry`), written before the executor completes its queue file, so the context reservation covers the gap. Holds contexts + normalized results, `finishResult`, `once` values, `state`, owner `{ pid, startId }`, tracked calls, backoff, `dormant`, `closeRequest`. A job record, never a status store.
- **Workspace handover**: the execution worktree and local branch are kept while the record exists (`utils/followupWorktree` guards claim, leftovers, stale-worktree removal, `pruneLocalBranches`, `clean`). A missing worktree is recreated at the same path from `origin/<workBranch>` (pushed) or `origin/<baseBranch>`, plus `copyEnvFiles` + `refreshCommand`.

### Host
- **Detached `followup-host` internal entry** (`utils/followupHost/main.ts`), own process group, under `locks/followupHosts/<id>/`; the single executor of start and close. Logs to `worker.log` as process `followup <id>`; author activity appends to the run's `<id>.log` transcript (`retainLumpcodeLogs` keeps it while the record exists).
- **Config load** (`utils/followupHost/loadConfig.ts`): every start borrows a discovery slot at `origin/<discoveryBranch>`, loads the config, releases the slot before calling `followup`. Branch gone → loads `workspacePath/.lumpcode` with a warning. So `followup` must read runtime files from `workspacePath` / `projectRoot`, never beside `import.meta.url`. A running host keeps the code it loaded.
- **`followup()` must return within `FOLLOWUP_INIT_TIMEOUT_MS`** (5 min, `src/consts.ts`); it registers listeners and may be called again on every relaunch.
- **Failures** (invalid config, throw without `closeRequest`, init timeout, unhandled rejection, SIGKILL/OOM) keep record/workspace/`once`/`state`; only the supervisor relaunches (`utils/followupHost/supervise.ts`, every 30 s, no network, 5 s → 5 min backoff reset after 10 min up). A config with no `followup` marks the record `dormant` (relaunched when `origin/<discoveryBranch>` moves). `disabled`, `stop`, `stop --force`, `restart` never stop a host.

### Close
- **Automatic** only with a pushed branch: the orchestrator tick sweep (`utils/followupHost/sweep.ts`) closes with `'merged'` (every pushed context `finished`) or `'branchDeleted'` (guarded by `startedAt < lsRemoteStartedAt`). Not-pushed contexts play no part.
- **Explicit**: `close()` (resolves at once) or `followup-close <id>` (`closeRequest` + `SIGUSR1`, 30 s wait, spawns `followup-host` when dead, `--force` skips handlers). Hosts also poll their record every 5 s.
- **Sequence** (`utils/followupHost/close.ts`): mark closed (`isClosed()`, `git` and new `lock()` refuse) → drain `lock` / in-flight calls after `followup` resolves → `onClose` in order (at least once) → end ephemeral scope → delete the contexts' `'context'` sessions with `cwd === workspacePath` → remove worktree + local branch → kill tracked calls → remove record last.

### Input semantics
- `git` is the shared `createCliGit` (`role: 'followup'`): `push()` defaults to the pushed branch (required `to` when none), a live closure check right before pushing to it; `commit({ context })` appends a `LUMP-Followup: <lump> - <context>` git trailer (never a marker). `contexts.ofCommit(sha)`: `LUMP:` marker, then the trailer, else `undefined`.
- `finishResult` carries the JSON value returned by `finish` (if any). `once` is persisted JSON per followup; `state` is a separate JSON map in the record. Both cleared on close.
- Ephemeral sessions last the host's lifetime; `'context'` sessions are not swept for `finished` while a followup holds `(lump, context, cwd)`.
- Kit: `openPr` (for `finish`, resumable, checks for an open PR first, retries 4 times by default, returns `{ succeeded: true, id, url, created } | { succeeded: false, error }` without throwing), `listenPrComments` (state-deduplicated polling, stops on `isClosed()`), `listFollowups` (shells `lumpcode followup-list --json`; use it in `contexts` to filter `push: false` contexts a followup holds).
