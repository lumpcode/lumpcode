# Learnings

## Expected

`desc.yml` (single `impl` stage) and `requirements.md` ask for an optional lump field `maxParallelRuns` (positive integer). It caps the lump's queued and running `LumpExecution`s and is enforced in `buildPlanningQueues` for both the worker planner and dedicated `lumpcode run`. `activeRuns` comes from `reservations.branches`, with an `onParallelCap` hook, and the planner ends a skipped due item as `nothingToDo` with the message `maxParallelRuns reached for lump <lumpName>`. The item also asks for validation tests, planning unit tests, an `orchestratorPlanner` integration test, and docs in `DOCS/config/lump.md`. There is no `testPlan.md` or `expect.yml`.

## Landed

Working-tree change. The marker commit does not exist yet.

- `packages/apps/cli/src/types/LumpJsConfig.ts`, `src/types/BranchDiscovery.ts`: `maxParallelRuns?: number` on `LumpJsConfig` and `DiscoveredLine`. `cli-types` re-exports `LumpJsConfig` from the CLI source, so it needed no edit.
- `src/utils/validateLumpJsConfigFields/main.ts`: `MAX_PARALLEL_RUNS_INVALID`. A value that is not a positive integer fails with `maxParallelRuns must be a positive integer (got <value>).`
- `src/utils/discoverBranch/main.ts`: passes the field into the discovered line. `src/utils/jsConfigToRunLumpInput/main.ts` strips it from the input given to the engine.
- `src/utils/lumpExecutionPlanning/main.ts`: `buildPlanningQueues` takes `activeRuns` and `onParallelCap`, and the queue stops at whichever cap is reached first.
- `src/utils/orchestratorPlanner/main.ts`: `activeRuns` from `reservations.branches`. A `cappedBy` map names the cap that was reached in the `nothingToDo` message.
- `src/utils/planIndependentLumpExecution/main.ts` (called by `runIndependentLumpExecution`): reaching the cap is a `Failure` that names `maxParallelRuns (<n>)` and the branches of the active runs, the same shape as the branch cap.
- Tests: `validateLumpJsConfigFields/unit.test.ts`, `orchestratorPlanner/weightedCycle.unit.test.ts` (where `buildPlanningQueues` unit tests live), `planIndependentLumpExecution/integration.test.ts`, and the new `orchestratorPlanner/caps.integration.test.ts`.
- New `src/testing/plannerTestContext.ts` (`plannerTestContext`, `readPlannerTick`, `inProcessBranchDiscovery`). It was extracted from `orchestratorPlanner/integration.test.ts`, which now uses it.
- Docs: `DOCS/config/lump.md` (a row beside `maximumNumberOfConcurrentBranches`) and `DOCS/start/worker.md` (a "Day to day" bullet).

Validation: `npm run build`, `check-types`, `lint`, `@lumpcode/cli` unit tests (2016 passed) and `test:e2e:ci` (77 passed, 1 skipped) all pass.

## Gap

- `runIndependentLumpExecution/` is unchanged. The `buildPlanningQueues` call for `lumpcode run` is in `planIndependentLumpExecution`, so `activeRuns` and the error message were added there.
- There is no `lumpConfig.schema.json`, and `maximumNumberOfConcurrentBranches` was never validated in `validateLumpJsConfigFields`. The new check is the first numeric field check in that validator.
- `maxParallelRuns` is lump-only. Unlike `maximumNumberOfConcurrentBranches`, it has no `project.json` / `local.json` default, and the requirements asked for none.
- The branch-cap planner test moved from `orchestratorPlanner/integration.test.ts` to `caps.integration.test.ts`, and the shared context helper was extracted. Without that, the 500-line test-file lint limit would have failed. `orchestratorPlanner/main.ts` was also kept under 300 lines by folding the two cap sets into one `cappedBy` map.

## Review

Problems found:

- **No test raced two planners on the cap.** Two `lumpcode run` calls at once could each have read `activeRuns = 0`. Nothing tested this, so a regression would not have been caught. Cause: implementation error (the testing strategy did not ask for a race test). Fix: added `planIndependentLumpExecution/integration.test.ts` "plans one LumpExecution and fails the other when two planners race on maxParallelRuns 1". It passes, and it fails when `activeRuns` is forced to `0`.
- **Docs said the next run starts "once the previous one has pushed".** A LumpExecution stays in `running/` after its push until it finishes (finish and `openPr` run after the push), and only then stops counting. Cause: implementation error. Fix: `DOCS/config/lump.md` now says "once the previous one has finished, while its branch waits for review".

Checked and sound:

- Races, crashes and signals: the planner (`orchestratorPlanner/main.ts:192-298`) and `planIndependentLumpExecution` (`main.ts:76-187`) both read `readReservations` and write the LumpExecution under the context reservation lock, so worker and `lumpcode run` cannot both pass the cap. After a kill -9, `recoverExecutionOrphans` moves the dead `running/` files to `done/` before the count. A crash between `enqueue` and the due item's `complete` leaves at most one extra count, never one too few.
- Existing code outside the change: every LumpExecution writer (`executionQueue.enqueue` in the planner, `enqueueClaimed` in `lumpcode run`) goes through the counted path. Shared mode and `lump-plan` (`evaluateTooManyOpenBranchesSkip`) ignore the field, which matches the non-goal.
- Validation: discovery loads configs through `getJsConfigFromLumpName`, which calls `validateLumpJsConfigFields`. An invalid value therefore becomes an error line that the planner skips, never a cap of `0` that blocks forever.
- Tests check behavior: validation, `buildPlanningQueues` (the cap minus active runs, the stricter cap, each hook), the planner end to end (a second due item gets `nothingToDo`, then the next run is planned while the first branch is still open on the remote), and `lumpcode run` (counts queued and running runs, but not done runs or other lumps' runs).
- Ambiguity: the spec does not say which line's value names the cap in the `lumpcode run` error. The change uses the first candidate that has one, as the branch cap does. The spec also does not say whether a capped due item waits. It ends as `nothingToDo`, as the spec says, the same as the branch cap.
- Scope: nothing in the spec is missing. The extra work (`plannerTestContext`, the moved branch-cap test, the `cappedBy` map) is needed to stay under the lint line limits, and none of it adds surface area for users.
- Simplification: nothing to remove. `onParallelCap` and `cappedBy` are the minimum needed to report which cap was reached.
