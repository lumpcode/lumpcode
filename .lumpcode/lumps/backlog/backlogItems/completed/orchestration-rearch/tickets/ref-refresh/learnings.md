# Learnings

## Expected

`desc.yml` / `requirements.md`: one CLI util `refreshRemoteTrackingRefs(branches?)`. It compares `ls-remote --heads` with the local `refs/remotes/origin/*` and returns early when nothing differs. Otherwise it fetches outside the git lock with `--no-write-fetch-head --no-auto-gc --refmap=` into `refs/lumpcode/mirror/<pid>-<startId>/<b>`. Then, under `gitCommonDirLock`, it re-reads the refs, skips every ref changed since the first read, and applies the rest in one `update-ref --stdin` transaction with old values. That transaction also deletes the mirror refs and deletes gone branches (only filtered ones when there is a filter). It never touches `origin/HEAD`, and any failure is a `Failure`. The ticket also adds the supervisor helper `removeMirrorRefsOfDeadOwners`. No caller changes (the executor ticket switches `makeLockedRefreshRemoteTrackingRefsFn`'s callers and deletes it).

`expect.yml`: `refreshRemoteTrackingRefs/main.ts` (+200, symbols `refreshRemoteTrackingRefs`, `removeMirrorRefsOfDeadOwners`, `mirrorRefPrefix`), `index.ts` (+1), `utils/index.ts` (+1).

`expect-test.yml`: `refreshRemoteTrackingRefs/integration.test.ts` (+340), covering every behavior listed in the requirements' testing strategy plus failure, mirror cleanup, and lock-not-held-during-fetch.

## Landed

Working tree, no marker commit yet:

- `packages/apps/cli/src/utils/refreshRemoteTrackingRefs/main.ts` (new, 221 lines): `refreshRemoteTrackingRefs({ projectRoot, branches?, gitLock })`, `removeMirrorRefsOfDeadOwners({ projectRoot, gitLock })`, `mirrorRefPrefix`, plus an exported `updateRefsTransaction({ cwd, commands })`. Git runs through a local `spawn` helper (argument array, stdin for `update-ref --stdin`, `GIT_TERMINAL_PROMPT=0`). If the transaction is not committed, it deletes its own mirror refs under the lock (best effort).
- `packages/apps/cli/src/utils/refreshRemoteTrackingRefs/index.ts` (barrel, 1 line).
- `packages/apps/cli/src/utils/index.ts` (+1 export; `makeLockedRefreshRemoteTrackingRefsFn` stays).
- `packages/apps/cli/src/utils/refreshRemoteTrackingRefs/integration.test.ts` (new, 231 lines, 12 tests on real repos with a bare remote and a second clone in `os.tmpdir()`). Lock-not-held: a slow `remote.origin.uploadpack` script, then the test acquires the lock in `fail` mode while the fetch runs. Push during the wait and overlapping refreshes: the test holds the lock and polls for mirror refs.

Validation: `npm run check-types` passes; the new suite passes on repeated runs. In the full CLI suite, only `src/commands/setup/testing/general.unit.test.ts` ("fresh shared TypeScript drive") fails, and it fails on the clean tree too. It is not caused by this change.

## Gap

- Mirror ref layout is `refs/lumpcode/mirror/<pid>-<startId>/<seq>/<b>`, not `<pid>-<startId>/<b>`. A per-process counter `<seq>` keeps two overlapping refreshes of one process (daemon lines share a pid) from overwriting each other's mirror refs. Dead-owner cleanup still keys on the `<pid>-<startId>` segment.
- Extra exported symbol `updateRefsTransaction`: the test "a wrong old value aborts the whole transaction" calls it directly, because no timing makes the race happen through `refreshRemoteTrackingRefs`.
- `main.ts` is 221 lines (estimate +200); the test file is 231 lines (estimate +340), with all listed cases covered more compactly.
- The util's input is `{ projectRoot, branches?, gitLock }` as in `expect.yml`, so it does not match core's `RefreshRemoteTrackingRefsFn` signature yet. The executor ticket adapts it when it switches the callers.
