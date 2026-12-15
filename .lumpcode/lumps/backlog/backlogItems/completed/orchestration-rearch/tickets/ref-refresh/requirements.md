# Requirements: Remote-tracking ref refresh

| Field | Value |
| --- | --- |
| **Backlog** | `ref-refresh` · priority **20** · sub-ticket of `orchestration-rearch` |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (CLI utils) |
| **Contract** | [`orchestration-rearch/requirements.md`](../../requirements.md) and [`types.md`](../../types.md) stay canonical; this file scopes the ticket and summarizes the decisions it implements. On a conflict, the parent wins. |

## Problem statement and motivation

Statuses read `refs/remotes/origin/*`. Today a full `git fetch` refreshes them under the git lock (`makeLockedRefreshRemoteTrackingRefsFn`), which holds the lock during network time and races with pushes that update their own tracking ref.

## Goals

1. **One function, `refreshRemoteTrackingRefs(branches?)`** (parents [5e](../../requirements.md#d5e), [5f](../../requirements.md#d5f); every branch when omitted): `ls-remote --heads` (filtered) and `for-each-ref` of the local tracking refs; nothing differs: done. Else, outside the git lock, `git fetch --no-write-fetch-head --no-auto-gc --refmap= origin +refs/heads/<b>:refs/lumpcode/mirror/<pid>-<startId>/<b> …` (`--refmap=` is required: without it git also force-updates `origin/<b>`, checked with git 2.54).
2. Under the git lock: re-read, **skip any ref changed since the first read** (a push or another refresh updated it), and apply the rest in one `git update-ref --stdin` transaction with old values (`update`, `create`, `delete`, plus deleting its mirror refs; all or nothing). Branches gone from the remote are deleted (among the filtered ones only, with a filter). `origin/HEAD` is excluded. No ancestor check: the skip alone never moves a ref back, and a force-push is applied like any change.
3. A refresh failure is reported to the caller, which ends its run `failed`; never "every context `toDo`" (today's `getToDoContextList` fallback stays for shared mode only).
4. Cleanup: private refs of dead owners are deletable by the supervisor (exported helper).

## Non-goals

- Who calls the refresh (tick, executor, `run`): later tickets.

## Technical approach

- New util `refreshRemoteTrackingRefs` replacing `makeLockedRefreshRemoteTrackingRefsFn`; the git lock is `gitCommonDirLock`, held only for the re-read and the transaction.
- Core already exports a `refreshRemoteTrackingRefs` (a plain `git fetch --prune`), the default of the injected `RefreshRemoteTrackingRefsFn`. The CLI util is the CLI's implementation of that injected function (extended with `branches?`), injected wherever the CLI passes one today; core's default stays for library use. Import it under a distinct local name where both are in scope.
- Push stays as today, under the git lock.

## What it removes

`makeLockedRefreshRemoteTrackingRefsFn` and its tests, once its callers move (the executor ticket switches them).

A util listed here that code from a later ticket still imports stays until the ticket that removes its last caller; `expect.yml` names what stays. The build and the test suite pass at the end of every ticket.

## Testing strategy

Integration tests on real repos (bare remote in `os.tmpdir()`): `--refmap=` leaves `origin/<b>` untouched; a filter touches only its branches; two overlapping refreshes never move a ref back; a force-push is applied; a push between read and transaction keeps the pushed ref; a deleted remote branch deletes its tracking ref; a wrong old value aborts the whole transaction; `origin/HEAD` untouched.

## Acceptance criteria

- The git lock is never held during network time.
- A concurrent push's tracking ref is never moved backwards.
- A failed refresh is an error, never a silent "all toDo".
