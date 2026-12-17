# Requirements: Code leftovers of the daemon model

| Field | Value |
| --- | --- |
| **Backlog** | `code-leftovers` · priority **22** · sub-ticket of `worker-leftovers` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (primary), `@lumpcode/core` (one comment), `lumpcode` meta package (one comment), `scripts/azure-daemon-vm/deploy.mjs` (prose). No public API, schema or docs change. |
| **Contract** | [`worker-leftovers/requirements.md`](../../requirements.md) stays canonical (its KEEP list included); this file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

After `orchestration-rearch`, the CLI still names test helpers, a result field, comments and two printed strings after daemons, and keeps three daemon-era exports nothing calls. A contributor reading them, or an operator hitting the lock busy message, is pointed at a process that no longer exists.

## Goals

1. **Printed strings** (parent decision 4):
   - `formatBusyMessage` in `utils/workspaceFileLock/main.ts`, both branches: "Wait for it to finish or stop the worker before running again."
   - `pollUntilPathExists` in `utils/pollUntil/main.ts`: `Timed out waiting for ${timeoutLabel} at ${filePath}`.
2. **`setup`**: `maybeStartDedicatedDaemon` becomes `maybeStartDedicatedWorker`; its success and the command's `data` carry `startedWorker?: boolean` instead of `startedDaemon`.
3. **Test helpers**: `testing/createDaemonCommandTestProject.ts` becomes `testing/createWorkerCommandTestProject.ts` (`createWorkerCommandTestProject`, `WorkerCommandTestProject`, same fields and behavior, comment "for worker command tests"). `testing/daemonTestEnv.ts` and the `bindDaemonTestEnv` option are deleted: nothing reads `getDaemonTestGlobalConfigFolder` since `aliveDaemonSpawn` went. The barrel `testing/index.ts` follows; the seven command test files that import the helper move to the new name.
4. **Dead exports deleted with their tests and barrel lines** (parent decision 5): `utils/lumpLine/` (`LumpLine`, `DedicatedLumpLine`), `utils/installProcessShutdown/`, and `isRunLumpLockWaitTimeoutFailure` (`runLumpFromJsConfig/failures.ts`, its re-export in `runLumpFromJsConfig/main.ts`, and `failures.unit.test.ts`, which tests only it). Check each for callers first (`git grep -w`); one with a caller is renamed for the worker instead and listed in `learnings.md`.
5. **Comments describe the worker**, one line each, no behavior change:

   | File | Today | Becomes (sense) |
   | --- | --- | --- |
   | `consts.ts` `DISCOVERY_SCAN_LOCK_HOLDER` | daemon discovery scans | discovery worktree moves and the supervisor's git maintenance |
   | `consts.ts` `REFRESH_COMMAND_TIMEOUT_MS` | dedicated-daemon `refreshCommand` after scan-branch checkout | one discovery worktree move or executor refresh (`refreshCommand` included) |
   | `workspaceFileLock/main.ts` `heldTokens`, `removeWorkspaceFileLocksHeldByDeadPid` | daemon lines share one pid; a daemon known dead | concurrent acquisitions of one process share its pid; a process known dead |
   | `refreshRemoteTrackingRefs/main.ts` | daemon lines share a pid | concurrent refreshes of one process share its pid |
   | `lumpAuthoringPackages/main.ts` | `warnedDaemonLumps`, "once per lump per daemon process" | `warnedLumps`, once per lump per long-lived process |
   | `transpileTypeScriptToCachedMjs/main.ts`, `resolveAuthoringPackage/main.ts`, `packages/apps/cli-meta/bin/lumpcode.js` | the daemon | the worker processes |
   | `coerceResolvedProjectLocalConfig/main.ts` | daemon freeze | read once at a worker process start |
   | `writeJsonFile/main.ts` | daemon meta is read fail-closed | worker state files are read fail-closed |
   | `packages/core/src/utils/liveStepIsolation/main.ts` | the daemon publishes them in its meta | the executor lists them in its `running/` file (`ExecutorLeftovers`) |
   | `testing/groupWithOrphan.ts` | a live daemon | a live executor |

6. **Azure VM script prose** (`scripts/azure-daemon-vm/deploy.mjs`, header and the three log lines): "dedicated Lumpcode worker host", "Azure worker VM deploy", "start the worker", and the last step "lumpcode start (the worker runs the committed groups)", as the Hetzner script already says. Folder, npm script and resource names stay (parent KEEP).

## Non-goals

The parent's KEEP list, in particular the legacy migration code, `resolveTargetLumpNames`, `createWorkflowRuntime/main.ts`, `execBinary`'s "daemonizing", the VM script names and the `daemon` npm keyword.

## Testing strategy

Tests first (`expect-test.yml`), no test asserts that a name is absent (`code-conventions/testing.md`).

| Level | What |
| --- | --- |
| Unit, new case | `workspaceFileLock/unit.test.ts`: a fail-mode contender gets a busy message that names the holder and ends "stop the worker before running again." |
| Unit, new case | `pollUntil/unit.test.ts`: `pollUntilPathExists` with `timeoutLabel: 'supervisor lock'` rejects with "Timed out waiting for supervisor lock at <path>". |
| Unit, updated | `setup/testing/resume.unit.test.ts`: `startedWorker` is `true` after the worker prompt is accepted. |
| Unit, renamed | `testing/createWorkerCommandTestProject.unit.test.ts` (from the daemon one, without the env-binding cases); the seven command tests import the new name. |
| Deleted | `installProcessShutdown/unit.test.ts`, `runLumpFromJsConfig/failures.unit.test.ts`. |
| Suite | `npm run check-types`, the CLI unit suite, `npm run test:e2e:fast`. |

## Acceptance criteria

- The lock busy message and the `pollUntilPathExists` timeout name no daemon (unit tests above).
- `setup --json` in dedicated mode with the worker accepted returns `startedWorker: true`.
- `git grep -iw -E 'daemon|daemons' -- packages/apps/cli/src packages/core/src packages/apps/cli-meta` finds only the parent's KEEP list.
- `lumpLine`, `installProcessShutdown`, `isRunLumpLockWaitTimeoutFailure` and `daemonTestEnv` no longer exist, and `check-types` passes.
