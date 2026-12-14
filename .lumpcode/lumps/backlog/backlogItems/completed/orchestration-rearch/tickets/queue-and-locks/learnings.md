# Learnings

## Expected

From `desc.yml`, `requirements.md`, `expect.yml` and `expect-test.yml` (there is no `testPlan.md`; the test scope is in `expect-test.yml`), with the parent `requirements.md` (decisions 1a, 2, 5a, 6, 10) and `types.md` ("Queues", lock files):

- `fileQueue/main.ts` (+280): `createFileQueue<T, R>({ queueDir })` with `enqueue`, `enqueueClaimed`, `claim`, `requeue`, `update`, `complete`, `cancelQueued`, `list`, `watch`, `recoverOrphans`. Uses the crash-safe write orders from `types.md`, ids and start ids in `[A-Za-z0-9_-]`, and `running/` names split on their last two dots.
- `workerPaths/main.ts` (+35): `workerDirPath`, `workerLocksDirPath`, `workerQueueDirPath`.
- `workerLocks/main.ts` (+120): `acquireWorkerProcessLock` (fail mode), `acquirePlannerLock`, `acquireDiscoverySlotLock`, `removeWorkerLocksHeldByDeadPid`, `LockFileContent`, `LongLivedProcess`.
- `workspaceFileLock/main.ts` (-15 / +45): a spec can name an absolute folder that is itself the lock (`<pid>.<startId>.<token>.lock`, no path hash, no legacy file) and can carry its own display payload. Existing specs stay unchanged.
- One-line barrels for each new util, plus three exports in `utils/index.ts`.
- Tests on real temp folders: every crash window, concurrent claims and recoverers, and the process, planner and discovery-slot locks.

## Landed

Working tree; the marker commit does not exist yet.

- `packages/apps/cli/src/utils/fileQueue/main.ts` (+313), `index.ts` (+1), `unit.test.ts` (+277, 24 tests)
- `packages/apps/cli/src/utils/workerPaths/main.ts` (+28), `index.ts` (+1)
- `packages/apps/cli/src/utils/workerLocks/main.ts` (+131), `index.ts` (+1), `unit.test.ts` (+172, 9 tests)
- `packages/apps/cli/src/utils/workspaceFileLock/main.ts` (-34 / +70): optional `spec.locksDirPath`. The acquire input gets an optional `payload`, and `workspacePath` / `lumpName` become optional (`workspacePath` defaults to the folder). File names are parsed per mode. In folder mode the legacy file is skipped, including in `removeWorkspaceFileLocksHeldByDeadPid`.
- `packages/apps/cli/src/utils/index.ts` (+3)

The existing `workspaceFileLock`, `gitCommonDirLock` and `workspacePathLock` tests pass unchanged, including the multi-process stress test. `check-types` is clean. In the full CLI suite, one test fails: `setup` "fresh shared TypeScript drive". It fails the same way with this change stashed, so it is not caused by this ticket. The other three failures went away after `npm run build`.

## Gap

- `recoverOrphans` **adopts** an orphan before it calls the policy. It does one rename to `running/<id>.<recovererPid>.<recovererStartId>.json`, so exactly one of several concurrent recoverers handles it. The contract only says to tolerate ENOENT and an existing `done/` file. Without adoption, two recoverers that both requeue could write `queued/` again after a new executor had claimed it, and the job would run twice. If the recoverer dies, the adopted file becomes an orphan again. If the policy throws, the file is renamed back. The policy still gets the original (dead) owner.
- `done/` files are created with `link` (no clobber) instead of a rename. The first writer of a result wins; a later recoverer or `complete` leaves it alone.
- A crash in `cancelQueued` leaves a `done/` file with no `result`. `recoverOrphans` does not fill the result in, because no policy input fits a job with no owner. That state is already safe: the job is cancelled, cannot be claimed, and is not requeued. Consumers have to accept `result` as optional in `done/`, which `list`'s type already allows.
- `fileQueue/main.ts` also exports `parseRunningFileName`, `QueueListEntry` and `OrphanPolicy`. `workerLocks` also exports `WorkerLockBusyError` / `AcquireWorkerLockResult`, and `workerPaths` exports `WorkerQueueName`. These are small additions to the listed symbols.
- Line counts: `fileQueue/main.ts` is +313 against an estimate of +280, mostly doc comments and the adoption step. `workspaceFileLock` is -34 / +70 against -15 / +45.

## Adjustments

None. The session did not change the expectation.
