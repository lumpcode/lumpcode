# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect-test.yml` (no `testPlan.md`) asked the testImpl stage to write the tests first, with new cases skipped:

- `createWorkerCommandTestProject` and its unit test replace the daemon helper and test, with no `bindDaemonTestEnv` option; `daemonTestEnv.ts` goes; the barrel and the seven command tests move to the new name.
- New cases pin the lock busy message ("stop the worker before running again.") and the `pollUntilPathExists` timeout ("Timed out waiting for supervisor lock at <path>").
- `setup` resume asserts `startedWorker`.
- The `installProcessShutdown` and `isRunLumpLockWaitTimeoutFailure` tests are deleted. Fixture names drop "daemon" (`old-holder`, a `state.json` with `desired`), and the `groupWithOrphan` comment names a live executor.

## Landed

This is the testImpl stage. The marker commit does not exist yet, so these are the working-tree changes under `packages/apps/cli/src/`:

- `testing/createWorkerCommandTestProject.ts` (+5 −9 against the daemon file it replaces, about 31 lines) and `testing/createWorkerCommandTestProject.unit.test.ts` (2 cases: the dedicated scaffold, and `lumpName`). `testing/createDaemonCommandTestProject.ts`, its unit test and `testing/daemonTestEnv.ts` are deleted. `testing/index.ts` is updated (+1 −2) and so is the `testing/groupWithOrphan.ts` comment.
- The `commands/{cancel,dashboard,restart,stop,transcript,worker-log,worker-status}/unit.test.ts` files import the new helper. `dashboard` drops its five `bindDaemonTestEnv: false` lines (+6 −11).
- Skipped new cases:
  - `utils/workspaceFileLock/unit.test.ts` (+21 −3, with the `old-holder` fixtures): the busy message from a fail-mode contender.
  - `utils/pollUntil/unit.test.ts` (+9): the timeout label.
- `commands/setup/testing/resume.unit.test.ts`: the accepted-worker case reads `startedWorker`.
- `utils/writeJsonFile/unit.test.ts`: the fixture is now `state.json` with `desired`.
- Deleted: `utils/installProcessShutdown/unit.test.ts`, `utils/runLumpFromJsConfig/failures.unit.test.ts`.

Checks: `tsc --noEmit` on the CLI is clean. The 13 touched suites pass: 98 tests passed, 3 skipped.

## Gap

- The whole `resume.unit.test.ts` case "writes local.json and can start a dedicated worker…" is `it.skip`, not just one line (+2 −2 instead of +1 −1). Its other assertions stay unchecked until the implementation stage removes the skip.
- The source of `installProcessShutdown`, `lumpLine` and `isRunLumpLockWaitTimeoutFailure` is not deleted yet. Only their tests went, as the expectation listed. Deleting the source is left to the implementation stage.
- Line counts are mostly close. The new helper test has 69 lines against the +55 estimate, because it keeps the old test's full scaffold assertions (git shows it as a rename at +8 −17).

## Impl stage

### Expected

`requirements.md` and `expect.yml` asked for:

- No "daemon" in the two printed strings: the lock busy message and the `pollUntilPathExists` timeout.
- `startedWorker` / `maybeStartDedicatedWorker` in `setup`.
- Delete `lumpLine`, `installProcessShutdown` and `isRunLumpLockWaitTimeoutFailure`, with their barrel lines.
- Rewrite the daemon comments to describe the worker.
- Change the Azure VM script prose.
- Remove the skips left by the testImpl stage.

### Landed

The marker commit does not exist yet, so this is the working tree:

- Printed strings:
  - `utils/workspaceFileLock/main.ts` (+4 −4): both busy-message branches now say "stop the worker", and the `heldTokens` and `removeWorkspaceFileLocksHeldByDeadPid` comments are rewritten.
  - `utils/pollUntil/main.ts` (+1 −1).
- `commands/setup/main.ts` (+6 −6): `maybeStartDedicatedWorker`, `startedWorker`.
- Deleted:
  - `utils/lumpLine/{main,index}.ts` (−10)
  - `utils/installProcessShutdown/{main,index}.ts` (−64)
  - their two lines in `utils/index.ts`
  - `isRunLumpLockWaitTimeoutFailure` in `runLumpFromJsConfig/failures.ts` (−8) and its re-export in `main.ts` (−1)

  `git grep -w` found no caller for any of them, so nothing was renamed instead.
- Comments:
  - `consts.ts` (+2 −2)
  - `refreshRemoteTrackingRefs`, `transpileTypeScriptToCachedMjs`, `resolveAuthoringPackage`, `coerceResolvedProjectLocalConfig` and `writeJsonFile` (+1 −1 each)
  - `lumpAuthoringPackages/main.ts` (+4 −4, `warnedLumps`)
  - `cli-meta/bin/lumpcode.js` (+1 −1)
  - `core/src/utils/liveStepIsolation/main.ts` (+1 −1)
- `scripts/azure-daemon-vm/deploy.mjs` (+4 −4): the header, "Azure worker VM deploy", "start the worker yet", and the final step "lumpcode start (the worker runs the committed groups)".
- Unskipped: the busy-message case in `workspaceFileLock/unit.test.ts`, the timeout-label case in `pollUntil/unit.test.ts`, and the whole dedicated-worker case in `setup/testing/resume.unit.test.ts`.

Checks: `npm run check-types` is clean. The CLI unit suite passed (191 files, 1497 tests). `test:e2e:fast` passed 38 tests; 1 file and 1 test were skipped.

`git grep -iw daemon` on the CLI and core sources, the cli-meta package and their tests now finds only KEEP-list hits: the legacy migration code, `LEGACY_DAEMON_STOP_WAIT_MS`, `removedCliNames`, `createWorkflowRuntime`, the legacy fixtures and the migration e2e. It also finds test-only names: `expandPrimaryBranches`, `readLocalConfig`, `readProjectJson`, `readProjectLocalConfig` and `localConfigFingerprint` cite earlier daemon-era ticket ids in describe titles. The ticket did not scope those, so they were left alone.

### Gap

- `workspaceFileLock/main.ts` is +4 −4, not +6 −6, because the two comment rewrites each stayed within one line.
- `test:e2e:fast` is a script of `@lumpcode/cli` (`npm run test:e2e:fast -w=@lumpcode/cli`), not a script at the repo root.

## Review

### Problems found

- `utils/refreshRemoteTrackingRefs/main.ts:17`: the rewritten comment said the same thing twice: "overlapping refreshes of one process (concurrent refreshes of one process share its pid)". The cause was an implementation error: the requirements table's wording was pasted into the existing sentence. The fix makes it "Distinguishes overlapping refreshes of one process (they share its pid)." It is comment-only, so no test can fail on it.

### Checked and sound

- Crash, kill -9, timeout and signal: the change alters no behavior. It changes two strings, renames one result field and one private function, deletes dead code and rewrites comments, so it adds no interleaving. `installProcessShutdown` had no caller (`git grep -w`), so deleting it removes no signal handler. The worker installs its own in `internalEntry` and `runWorkerSupervisor`.
- Callers of the deleted exports: `git grep -w` finds none in code for `lumpLine`, `LumpLine`, `DedicatedLumpLine`, `installProcessShutdown`, `isRunLumpLockWaitTimeoutFailure`, `daemonTestEnv`, `bindDaemonTestEnv`, `createDaemonCommandTestProject`, `startedDaemon` or `maybeStartDedicatedDaemon`. The only hits left are `.agents/memory/domain/daemon.md` and `ontology/branches.md`, which `memory-leftovers` rewrites.
- Acceptance grep: `git grep -iw -E 'daemon|daemons'` on the CLI and core sources and on cli-meta finds only KEEP-list hits. Those are the 0.11 legacy code and tests, `LEGACY_DAEMON_STOP_WAIT_MS`, `groupConfig`'s `maxRunsPerTrigger` note, `startWorker`'s 0.11 refusal, the ticket-id `describe` labels and `createWorkflowRuntime`.
- Tests attack the behavior, not the code's shape:
  - The busy-message case (`workspaceFileLock/unit.test.ts:106`) uses a real second fail-mode contender and anchors the message's end with `$`.
  - The `pollUntil` case (`unit.test.ts:96`) would fail on the old "waiting for daemon supervisor lock" text.
  - The `setup` resume case (`resume.unit.test.ts:234`) asserts `startedWorker: true`.
  - Only the branch of the busy message that names a holder is tested. The other branch got the same one-word edit, which was accepted without its own case.
- Spec silences: `writeJsonFile`'s comment says "state and queue files", following `expect.yml`. That is accurate, because `fileQueue` and `orchestratorStatus` write through it. `lumpAuthoringPackages` names "orchestrator, executor" as its long-lived processes, also following `expect.yml`. The Azure script's last line matches the Hetzner one word for word.
- Scope: nothing is missing against `expect.yml`. The only extra is that the whole `setup` dedicated-worker case is now unskipped, which the testImpl gap called for. No public API, schema or docs changed.
- Checks after the fix: `npm run check-types` is clean. The 12 touched CLI suites pass (102 tests).
