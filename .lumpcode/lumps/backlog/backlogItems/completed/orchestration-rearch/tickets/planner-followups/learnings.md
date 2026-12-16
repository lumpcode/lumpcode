# Learnings

## Expected

Parent decisions 3 and 4 ("fresh at the moment of acting", decided 2026-12-16), in `@lumpcode/cli` only:

- Planner (`orchestratorPlanner/main.ts`, about -25 / +60): `groupCancellation` moves from before branch discovery to the fill, right before each LumpExecution is written; a cancelled item releases its contexts. A child's read is used only when fresh (the child started after `tickState.lsRemoteAt`, or its sha equals `tickState.remoteShas` for the branch); otherwise it is dropped (logged) and a new child reads the branch. A lump the running child did not read keeps its item not ready instead of ending `nothingToDo`.
- Tick (`orchestratorTick/main.ts`, about -10 / +50): each tick, a `disabled`, invalid or `duplicateId` group gets `lastFiredAt` = now, and the cron state of a group whose file is gone is deleted. Before coalescing, the missing positions of a half-written cycle are written.
- Tests (expect-test.yml): planner about +150 (group disabled during discovery, stale late child, lump not read by the running child); tick about +90 (half-written cycle then next occurrence, disabled then ok again across a restart, deleted then restored group).

## Landed

Working tree, no marker commit yet:

- `packages/apps/cli/src/utils/orchestratorPlanner/main.ts` (+104 / -49):
  - `Child` gets `startedAt`.
  - Per branch, `discoverBranches` now loops. It reuses a late child only when that child's read is fresh; a stale late child is removed from `state.children` (logged) and a new child is started.
  - Once the late child ends, any wanted lumps it did not read go to a second child. If it has not ended within the delay, those lumps are returned as `unread`.
  - At the fill, `groupCancellation` runs per item before the planning queue entry is taken, so the item takes no contexts. While `readComplete` is false the item is re-queued.
  - An item with no entry whose lump is `unread` on a candidate branch goes back to `queued/` (new `PlanBatchResult.waiting`) with the reason "not read by the running child".
- `packages/apps/cli/src/utils/orchestratorTick/main.ts` (+51 / -26):
  - New `advanceIdleGroups`. For each group id with no `ok` copy it writes `lastFiredAt` = now. Once `readComplete`, it deletes any `groups/*.cron.json` with no matching group.
  - Writing a cycle is now a local `write(dueAt)`. When a fire coalesces, it first writes the missing positions of each pending occurrence.
- `packages/apps/cli/src/utils/orchestratorPlanner/integration.test.ts` (+129 / -3): the three listed cases (a gated runner), plus an update to the existing 4b test.
- `packages/apps/cli/src/utils/orchestratorTick/integration.test.ts` (+67): the listed cases, plus a case where an invalid group file also moves `lastFiredAt` to now.

## Gap

- Line counts are above the estimates: the planner has +104 against +60 because per-branch discovery became a loop. The tick is close to its estimate.
- One behavior change beyond the listed tests: the existing 4b test (`the next batch reuses the late child`) asserted a single child on `feature/slow`. Lump `m` also exists on that branch and the late child had not read it, so a second child now reads `m` there. The test now asserts the children's lumps (`[['s'], ['m']]`).
- `PlanBatchResult` gained a `waiting` count, which expect.yml did not name.

## Review

Problems found and fixed in the working tree:

- **This batch's own child was never checked for freshness** (implementation error). `discoverBranches` checked freshness only for a late child (`!own && !isFresh`). If a tick listed a new sha while the batch's own child was reading, the batch planned from the old read. That breaks "never plan from a read older than the tick's last `ls-remote`" (parent decision 4 and expect.yml: "a child's outcome is used only when fresh"). Fix (`orchestratorPlanner/main.ts`, discovery loop): a successful own read that is stale is dropped (logged) and the branch is read again. Past `readyDelayMs` from the start of the batch, the branch is not ready instead, so a branch that keeps moving cannot loop the batch. A failed own child is not a read and stays not ready as before. New test: `this batch's own child read at a sha a tick replaced while it ran is dropped` (it plans the old context without the fix).
- **A cycle that was written whole was later extended** (ambiguous spec: how to tell that a cycle is "incomplete"). On each coalesced fire the tick wrote every position of the current cycle missing from disk, for every pending occurrence. So a lump added after a whole cycle was written, or a raised weight, added items to the old occurrence. A sibling item trimmed from `done/` by `logRetention` would also be written again, and that lump would run twice. Parent decision 3 defines a half-written cycle as one whose `lastFiredAt` still names the occurrence before it. Fix (`orchestratorTick/main.ts`): only pending occurrences later than the group's `lastFiredAt` are resumed. New test: `a cycle that was written whole is not extended at the next occurrence` (without the fix it writes one item for lump `c`).

Checked and found sound:

- Crash mid-cycle: `lastFiredAt` is written last, ids are deterministic, and `runOrchestrator` runs the first tick before the planner loop starts. So the resume always sees the pending items before the planner can consume them.
- kill -9 during `advanceIdleGroups`: at worst one cron file is lost or corrupt, and the group restarts at now, which is the intended outcome for a group that cannot fire. Deletion waits for `readComplete` (unseen is not gone).
- Group check at the fill: `groupCancellation` reads the shared `tickState` the tick updates in place. It runs before the planning queue entry is taken, so a cancelled item reserves nothing. While `!readComplete` the item is re-queued, not cancelled.
- Waiting items do not spin the planner: each re-claim waits on the running child for up to `readyDelayMs`, as 4b already does.
- No code outside the touched files reads `groups/*.cron.json` or relies on the old discovery-then-cancel order. `PlanBatchResult.waiting` is only passed through `onBatch`.
- Tests check queue contents and LumpExecutions on real repos, with a gated runner for the races (a group disabled during discovery, a stale late child, a lump not read, a stale own child) and cron state across a restart.
- Spec silent, choice kept: items of a group already disabled when claimed now go through branch discovery before being cancelled (the spec moves the check, it does not keep both). This costs discovery time, not correctness.
- Not fixed, noted: on a restart where the ref refresh fails, the tick reads a branch at its local tracking ref and sets `readComplete`. A group present on the remote but missing from that old ref then has its cron state deleted and later starts at now. This only skips a missed occurrence and comes from the existing fallback in `readChangedBranches`.
