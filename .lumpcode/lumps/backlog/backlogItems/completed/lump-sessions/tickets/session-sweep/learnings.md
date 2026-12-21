# Learnings

## Expected

`session-sweep` (ticket 3 of `lump-sessions`, priority 29, depends on `named-sessions`). Contract: the parent's `requirements.md` D7 to D14 and `types.md` ("CLI: deletion", "CLI: the sweep").

- `loadSessionCommandModule` (D13): `undefined` for `loadable: false`. Otherwise it resolves in `getCommandPath` order: project, then global, then the installed presets of this CLI version. A project command comes from a discovery slot moved to the latest `origin/<record.discoveryBranch>` (slot lock in wait mode), with one slot per discovery branch group. In shared mode it comes from the current checkout.
- A `session-deletion` internal entry with input `{ records, projectRoot, globalConfigFolderPath, projectName }` that runs `deleteSessionData` and logs to `worker.log`. `spawnSessionDeletion` starts it detached and does not wait.
- `sweepSessions` (D12):
  - Reads owner liveness and the `'context'` statuses before the lock. Statuses are grouped by `(lump, baseBranch)`, read on the local tracking refs, and a group whose read fails is skipped.
  - Under the lock it `take`s ephemeral records with a dead owner (`ownerDead`), idle `'context'` records (`idle`) and finished `'context'` records (`contextFinished`).
  - Logs one line per record, spawns the child, never throws, and does not sweep a registry that is not writable.
- Callers: once per `runOrchestratorTick` after the ref refresh, and in `run` before planning in both modes (`Injections.sweepSessions`).
- `expect.yml` scope: about +623 lines over 10 files.

## Landed

Working-tree change (the marker commit does not exist yet). All files are in `packages/apps/cli/src/`.

- `utils/deleteSessionData/main.ts` (+125 / -1): adds `loadSessionCommandModule`, `deleteSessionsOutOfProcess` (the child's body) and `spawnSessionDeletion`.
  - `loadSessionCommandModule` takes an optional `projectConfigFolderPath`, the `.lumpcode/` folder of the tree to read. It uses `getCommandPath` and copies only `command` and `deleteSession`.
  - `deleteSessionsOutOfProcess` reads the mode from `local.json`. In dedicated mode it groups the records by `discoveryBranch` and takes one slot per group through `ensureDiscoveryWorktreeLatest`, which also refreshes the tracking ref. It releases the slot after the group. In shared mode it reads `projectRoot/.lumpcode`.
  - `spawnSessionDeletion` writes the child's output to `worker.log`.
- `utils/internalEntry/main.ts` (+29 / -1): `'session-deletion'` in `InternalEntryName`, `SessionDeletionEntryInput`, and `sessionDeletionEntry`, which logs through `createWorkerLogLogger` with process `session-deletion`.
- `utils/sweepSessions/main.ts` (+99), `index.ts` (+1): `SweepReason` and `sweepSessions`, with `spawnSessionDeletion` injectable.
- `utils/index.ts` (+1): exports `sweepSessions`.
- `utils/orchestratorTick/main.ts` (+6): calls the sweep after the `ls-remote` and ref refresh block. `sweepSessions` is an optional input.
- `commands/run/main.ts` (+15): `sweepBeforePlanning` runs after log retention in the dedicated and the shared path. `Injections.sweepSessions` is the injection point.
- Tests:
  - `utils/sweepSessions/integration.test.ts` (+193, 7 cases)
  - `utils/deleteSessionData/integration.test.ts` (+151, 4 cases; the entry runs end to end through `runInternalEntry`)
  - `commands/run/unit.test.ts` (+49, 3 cases)
  - `utils/orchestratorTick/integration.test.ts` (+30 / -1, 1 case)
  - `utils/internalEntry/unit.test.ts` (1 line: the list of known entries)

Validation: `npm run check-types` passed, `npm run test -w=@lumpcode/cli` passed (204 files, 1681 tests), `npm run build` passed, and `npm run test:e2e:ci -w=@lumpcode/cli` passed (73 tests, 1 skipped).

## Gap

- Three files outside `expect.yml` changed:
  - `utils/orchestratorTick/integration.test.ts`: a case covering the acceptance criterion that the tick calls the sweep once and that a throwing sweep does not stop it.
  - `utils/internalEntry/unit.test.ts`: the "unknown entry" message now lists `session-deletion`.
  - `utils/deleteSessionData/main.ts`: also exports `deleteSessionsOutOfProcess`, which `types.md` does not list.
- `loadSessionCommandModule` has an extra optional `projectConfigFolderPath` input that `types.md` does not list. The caller passes it so that one slot per branch group serves every record of the group.
- Status read failure: core's `getContextStatus` returns `toDo` when `git log` fails and never fails, so the sweep counts a status read as failed only when `refs/remotes/origin/<baseBranch>` does not resolve, or when the read throws.
- In dedicated mode, a group with at least one loadable record always takes a slot, even when all its commands are presets. The slot is needed to know whether a project command of the same name overrides the preset.
- The line counts are close to the estimates. The sweep test is 193 lines against an estimate of 180, and `deleteSessionData/main.ts` is +125 against +110.

## Review

Problems found and fixed in the working tree. Each fix has a test that fails without it.

1. **A deletion child could call the wrong branch's project command** (implementation error; the spec does not say whether the child is one process or several). One child handled every discovery branch group in turn. Node caches an imported module by its URL, and the default pool size is 1, so slot 0 serves every branch. A project command in `.js` (native import, so no mtime-keyed transpile path) was imported once at the first branch's path. Every later group read in that same slot then got the first branch's module. This breaks D13 ("a project command from the latest `origin/<record.discoveryBranch>`"). Fix: `spawnSessionDeletion` (`utils/deleteSessionData/main.ts`) now starts one detached child per discovery branch, so no process reads two branches. It has a test-only `entryScript` input. Test: `spawnSessionDeletion starts one detached child per discovery branch and returns at once`.
2. **A discovery branch gone from origin left all of its group's data** (ambiguous spec: D13 does not say what happens when no slot can be had). When `ensureDiscoveryWorktreeLatest` failed, every record of the group was left, presets and global commands included. Feature branches are deleted after their merge, so the context sessions of a `feature/*` lump would never be cleaned when they expire. Fix: on a slot failure, the group is still deleted with global commands and presets. Only project commands are skipped (one warning per record). To support that, `loadSessionCommandModule` accepts `projectConfigFolderPath: null`, and `getCommandPath`'s `localConfigFolderPath` is now optional (without it, no project lookup). Trade-off: when the branch is gone, a project command that overrides a preset of the same name resolves to the preset. Test: `a discovery branch gone from origin still deletes with presets; only project commands leave their data`.

Follow-ups, not fixed:

- `session-commands` (ticket 4): `session-delete` runs the loader inline in one process. If it deletes records of several discovery branches through one slot, it hits problem 1. It should split per branch the same way, for example one `deleteSessionsOutOfProcess` call per branch in a child.
- The status read uses `makeGitCommitMessageFnFromLumpName`, which always builds the default `LUMP: <lump> - <context>` marker. A lump with a custom `gitCommitMessage` therefore never shows as `finished`, and its context sessions only expire as `idle`. This predates the ticket (`getContextStatuses`). Spec gap: D12 does not mention custom markers.

Checked and found sound:

- Interleavings: liveness and statuses are read before the lock. `reasonOf` runs inside `take`'s predicate on the records read under the lock, so a `lastUsedAt` refreshed after the read is honored. A record added after the read has no status or liveness result and is kept until the next sweep. No test attacks this ordering deterministically (there is no hook between `list` and `take`); it was checked by reading `sweepSessions/main.ts` and `sessionRegistry/main.ts` (`take` → `modify`).
- Ephemeral owner identity: `pid:startId`, so a reused pid does not count as live.
- A kill -9 between `take` and the spawn, or of the child mid-run: records are already gone and agent data is left. D14 accepts this (records leave first, no retry). The slot and registry locks are freed by the liveness rule.
- A registry that turns non-writable between `list` and `take`: `take` returns nothing and the predicate is not called, so no child starts.
- A write failure in `take`: the outer `catch` returns `taken: []` and nothing is spawned, so the registry and the data stay consistent.
- The tick and `run` load no user code. `sweepSessions` imports only the registry, git reads and the spawner. The tick's `argv[1]` is the bundle, and the `run` process is the bundle the bin spawned, so the child re-runs the CLI.
- Other code against the new rules: `getCommandPath`'s other callers (`jsConfigToRunLumpInput`, `setup`) are unchanged by the now-optional field. No other caller deletes agent data outside a scope.
- Callers: the tick sweeps once after the `ls-remote` and ref refresh, and a throw is logged (orchestratorTick test). `run` sweeps once before planning in both modes, and a throw does not stop it (run unit tests).
- Statuses: they are grouped by `(lump, baseBranch)`, read with `skipRefresh` (no fetch), and a group whose `origin/<baseBranch>` does not resolve is skipped. The sweep tests cover `finished` against `branchPushed`, and a failed group against a healthy one.
- Idle: the threshold is strict (`>`), the default is 30 days, and an unparsable `lastUsedAt` is never idle. A `'context'` record with a dead owner is not taken for that reason (test).
- The slot wait is capped by `ensureDiscoveryWorktreeLatest`'s default (about 16 minutes), the same as branch discovery. Past that cap the group now falls back as in problem 2.

Validation after the fixes: `npm run check-types` passed. The touched suites passed: `deleteSessionData`, `sweepSessions`, `getCommandPath`, `orchestratorTick`, `run`, `internalEntry`, `jsConfigToRunLumpInput` and `setup` (18 files, 188 tests). The full CLI suite and the E2E suite were not rerun.
