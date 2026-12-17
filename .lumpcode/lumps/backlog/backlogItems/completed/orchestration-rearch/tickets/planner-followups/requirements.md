# Requirements: Planner follow-ups

| Field | Value |
| --- | --- |
| **Backlog** | `planner-followups` · priority **21** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | `supervisor` |
| **Packages** | `@lumpcode/cli` |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

The review of the `orchestrator` ticket found places where the planner or the tick acts on state read too early, and one crash case that loses a lump's turn without a log line. None runs wrong work (the executor validates every context), but they break what the spec promises the operator: a disabled group stops, every lump gets its turn, a status says what happened.

## Goals

Implement parent decisions [3](../../requirements.md#d3) and [4](../../requirements.md#d4) as now written ("fresh at the moment of acting", decided 2026-12-16):

1. **Group checked right before the write**: today `planClaimedBatch` checks the group (`groupCancellation`) before branch discovery, which can take up to about two minutes. The check moves to the fill, right before each due item's LumpExecution is written, still against the tick's last read; an item whose group became disabled, gone or no longer covers its lump meanwhile ends `cancelled` with the reason, and its reserved contexts are released.
2. **A branch read is used only when fresh**: never plan from a read older than the tick's last `ls-remote`. A child's outcome (`DiscoveredLine`s) is fresh when the child started after that `ls-remote` (it resolves its target with its own, newer one) or read the sha that `ls-remote` lists; it serves only the lumps it read. A late child of an earlier batch whose sha is stale is dropped (logged) and a new child reads the branch; a lump the running child did not read waits for a new child instead of ending `nothingToDo` ("no free context"): its item stays not ready for that batch with the reason "lump not read by the running child", or is read by a second child once the first ends.
3. **A half-written cycle is resumed**: when a group has due items of an occurrence still queued or running and that occurrence's cycle is incomplete (fewer positions in the queue folders than the cycle has, because the tick crashed between writes), the tick first writes the missing positions of that occurrence (ids are deterministic, so nothing is written twice), then coalesces the new occurrence as today.
4. **A re-enabled group starts at now**: each tick, a group that is `disabled`, invalid or a `duplicateId` gets its `lastFiredAt` moved to now (the tick writes its cron state as for a coalesced fire), so once it is `ok` again it fires only at its next occurrence, never at once. This survives a restart, since the cron state is on disk. A deleted group file has no state to advance: its `groups/<id>.cron.json` is deleted, so a group file that comes back starts as a new group.

## Non-goals

- A network call per action: "fresh" is the tick's last `ls-remote` (at most 30 s) and the files on disk.
- Waking the next batch when a late child ends (latency of a few seconds, dropped on 2026-12-16).

## Testing strategy

Integration tests on the planner and the tick with real temporary repos (behavior, never which function ran):

- a group disabled while its branch discovery runs (a discovery runner that waits, then the tick state updated): the item ends `cancelled` with the reason and no LumpExecution is written;
- a late child whose read is at an old sha: the next batch plans from a new read (a context added in the new commit is planned);
- a batch that wants a lump the running child did not read: the item does not end `nothingToDo`, and is planned once a child reads that lump;
- a crash between the due items of one cycle (two of three written), then a restart after the next occurrence: the third position is written, the new occurrence coalesces, and every lump of the cycle gets its LumpExecution;
- a group disabled at one tick and enabled at the next, with a past occurrence: nothing fires at once; it fires at its next occurrence.

## Acceptance criteria

- No LumpExecution is written for a group that was disabled before that LumpExecution's write (within one tick of the change).
- A discovery read never plans from a sha older than the tick's last `ls-remote`.
- After a crash mid-cycle, every lump of that cycle gets its turn.
