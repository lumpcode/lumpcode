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
