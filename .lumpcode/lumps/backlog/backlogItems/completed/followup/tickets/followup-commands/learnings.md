# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`; depends on `followup-api`) and `requirements.md` ask for:

- `lumpcode followup-list` (`--lump`, `--context`, `--json`). It reads records only through `openFollowupRegistry`, computes `hostLive` from `isOwnerProcessLive`, sorts by `startedAt` then `id`, prints a padded table (`ID LUMP CONTEXTS BRANCH HOST STARTED`), and with `--json` returns `ListedFollowup[]`.
- `lumpcode followup-close <id>`:
  - Live host: `requestFollowupClose` (SIGUSR1), then a wait of up to `FOLLOWUP_CLOSE_WAIT_MS = 30_000` (injectable).
  - Dead or dormant host: `runFollowupHost({ detached: false })` runs inline. If it returns `'busy'`, the command enters the wait loop.
  - `--force`: `forceCloseFollowup`.
  - Statuses: `closed` / `closing` / `forcedClosed`.
- A kit helper, `listFollowups`, that runs `lumpcode followup-list --json` through `execBinary` and parses the `{ messages, data }` envelope.

The testImpl stage writes these as skipped tests. There is no `testPlan.md` or `expect.yml` on this ticket or on its parent.

## Landed

### testImpl stage

All new suites use `describe.skip`. The modules under test do not exist yet, so each test loads `./main` with a dynamic `import(/* @vite-ignore */)`, the same pattern as `loadFollowupHostModule`. The impl stage replaces these with static imports.

- `packages/apps/cli/src/commands/followup-list/unit.test.ts` (9 tests):
  - `followupList` is registered.
  - An empty list prints `No followups.`.
  - Table: sort order, `live`/`dead`/`dormant`/`closing` (`closing` beats live), `—` for unpushed, comma-joined contexts, `YYYY-MM-DD HH:mm`, aligned columns.
  - `hostLive` with no owner.
  - `--lump` and `--context` filters.
  - The exact `--json` `ListedFollowup` shape (`branch` only when pushed).
  - Records are never mutated.
  - Through `addCommand`, stdout is exactly `{ messages, data }` with no `success` field.
  - Fails outside a project.
- `packages/apps/cli/src/commands/followup-close/unit.test.ts` (4 tests): `followupClose` is registered, `FOLLOWUP_CLOSE_WAIT_MS === 30_000`, an unknown id fails with `Followup "<id>" not found.` (with and without `--force`), and the command fails outside a project.
- `packages/apps/cli/src/commands/followup-close/integration.test.ts` (7 tests, real git fixtures via `createFollowupHostProject`):
  - Live host closes through SIGUSR1, runs `onClose('closed')`, cleans up, and returns `closed`.
  - Hung host returns `closing` after a 500 ms wait. Then `--force` SIGKILLs the host's group, skips `onClose`, removes the worktree, context session and record, and returns `forcedClosed`.
  - Dead host runs inline. Through `addCommand --json` it prints one clean JSON line and neither `exit` nor `process.exit` is called.
  - Dormant host closes without handlers.
  - Dead host whose `origin/<discoveryBranch>` is gone still closes.
  - `'busy'` race: the test holds `locks/followupHosts/<id>/`, and the command waits until the "winner" removes the record. It does not report `closed` early.
  - A busy lock held past the wait returns `closing`.
- `packages/recipes/src/kit/listFollowups/unit.test.ts` (9 tests). A fake executable in `os.tmpdir()` prints the real `cliLog` envelope. Tests:
  - argv and cwd
  - empty list
  - `--lump`/`--context` forwarding
  - default `lumpcode` on PATH
  - non-zero exit with stderr `{ messages }` throws with the message
  - non-JSON stdout throws
  - missing `data` array throws
  - missing binary throws
  - exported from the kit and the package root

### impl stage (working tree, marker commit not yet created)

New files:
- `packages/apps/cli/src/commands/followup-list/{main,index}.ts`:
  - Reads only `openFollowupRegistry(...).list()`, filters by `--lump` / `--context`, sorts by `startedAt` then `id`.
  - Exports `ListedFollowup` and `formatFollowupTable` (same padding scheme as `formatSessionTable`).
  - A record with no `owner` is `hostLive: false`. `isOwnerProcessLive` throws on `undefined`, so it is never called for those records.
- `packages/apps/cli/src/commands/followup-close/{main,index}.ts`:
  - Default mode calls `requestFollowupClose`. A missing record gives `Followup "<id>" not found.`
  - One 100 ms poll loop with a single deadline. While the owner is live, it only polls. Whenever the owner is not live, `runFollowupHost({ detached: false })` runs inline with the CLI logger. `'busy'` keeps polling, so the inline run is retried if the lock holder dies (changed in review).
  - `--force` calls `forceCloseFollowup`, and its `'absent'` result maps to not found.
  - There is no cleanup code in the command.
- `packages/recipes/src/kit/listFollowups/{main,index}.ts`: `listFollowups` plus the `ListedFollowup` and `ListFollowupsInput` types. It calls `execBinary`. On a non-zero exit it throws with the stderr `{ messages }` joined (or the raw stderr or exec message). It also throws on invalid JSON or a missing `data` array.

Edited files:
- `packages/apps/cli/src/consts.ts` (`FOLLOWUP_CLOSE_WAIT_MS`)
- `commands/index.ts`, `main.ts` (registration and injections)
- `packages/recipes/src/kit/index.ts` (export)
- The four test files: unskipped, with dynamic `loadCommand` / `loadListFollowups` replaced by static `./main` imports. The listFollowups test types `ListFollowups` as `typeof listFollowups`.

Checks: `check-types`, `lint`, `@lumpcode/cli` (2010 tests), and `@lumpcode/recipes` (166 tests) all pass.

## Gap

- The live-host close test runs `runFollowupHost` **in the test process**, listening on real `process` signals, instead of a detached `followup-host` (a detached host needs the ncc bundle). The hung host is a separate stand-in process, so `--force` SIGKILL never targets the test process.
- The tests pin choices the requirements leave open:
  - The wait injection is named `followupCloseWaitMs` on the command's `Injections`.
  - A busy inline run whose lock holder never finishes returns `closing` when the wait ends.
- Nothing checks the `lumpcode` (cli-meta) re-export directly. It re-exports `@lumpcode/recipes` wholesale, so the test only checks the recipes package root.
- The acceptance criterion "never reads `~/.lumpcode/workers/`" is covered by behavior only: the fake-binary project has no registry files. No test inspects the source.
- impl stage:
  - `runFollowupHost` outcomes other than `closed` / `absent` / `busy` (`dormant`, `stopped`, `failed`) are not covered by the requirements. The command returns `commandFailure('Followup "<id>" did not close; pass --force to close it without its onClose handlers.')` for them.
  - `packages/apps/cli/DOCS/reference/commands.md` does not document the new commands yet. That belongs to the umbrella's `docs` ticket.

## Review

### Problems found

1. **A busy inline run never noticed the lock holder dying, and the wait could reach 2 × 30 s** (implementation error; the spec says `'busy'` "enters the 30 s wait loop in step 2", and step 2 falls through to the inline run when the host dies). `closeFollowup` waited on the live host, then ran inline, then on `'busy'` started a second, separate wait with `untilHostDies: false`. Race: the supervisor's detached host wins `locks/followupHosts/<id>/`, then crashes (or is SIGKILLed) before closing. Its lock frees, but the record and `closeRequest` stay. The command polled until the deadline and reported `closing`, even though it could have closed the followup itself. **Fix:** one poll loop with one deadline (`followup-close/main.ts`). Each tick checks the record: gone means `closed`. If the owner is not live, it runs `runFollowupHost` inline; `'busy'` keeps polling. This also removed the `waitForClose` helper and its `untilHostDies` flag. **Test:** `a busy inline run whose winner dies without closing` holds the host lock, frees it after 300 ms without removing the record, and expects `closed`, `onClose('closed')` and full cleanup well before the 20 s wait. Before the fix it returned `closing`.
2. **The failure message pointed to the worker log** (implementation error). An inline run logs through the CLI logger, not to `worker.log`. The message is now `Followup "<id>" did not close; pass --force to close it without its onClose handlers.`

### Open risk, not fixed (spec gap)

- **User code left running in the CLI process after an inline close.** On a dead host whose lump has a `followup`, the inline `runFollowupHost` calls the author's `followup()` in the `followup-close` process (it must, so that `onClose` gets registered), then closes. The detached `followup-host` entry ends with `process.exit`. The CLI ends naturally (`addCommand` never exits on success), so a timer or listener the author did not tie to `signal` (pattern.md's own `setInterval`) keeps `lumpcode followup-close` alive after it prints `Closed`, and keeps that timer firing on a closed followup. A fix needs a decision outside this ticket. Options: exit after output for this command, run the inline host as a non-detached `followup-host` child, or skip calling `followup()` when `closeRequest` is already set (the handlers would then be lost). Recommended follow-up for `followup-api` / the `docs` ticket: have pattern.md clear its interval in `onClose`, or use `signal`.
- With `--verbose` off but not `--json`, a `'busy'` retry logs `another runner holds it` at info level on each 100 ms tick while the holder has no live owner in the record (for example a concurrent `--force` cleanup). It is noisy but harmless, and lasts only while the holder runs.

### Checked and sound

- kill -9 of `followup-close` during the live wait: only `closeRequest` was written, and the live host still closes.
- kill -9 during an inline run: the record keeps `closeRequest` and names the dead CLI pid as owner. The supervisor relaunches a host, or the next `followup-close` runs inline again; dead-pid lock files are reclaimed.
- Signals: the inline host listens on the CLI's SIGINT/SIGTERM. Ctrl-C before the close gives `stopped`, which maps to a clean failure. During `closeFollowupCleanup` the cleanup still finishes (it is best effort and converges).
- `--force` against a live inline `followup-close` in another terminal kills only that pid (`detached: false`), as `forceCloseFollowup` specifies.
- `--json` stdout: the inline host's info and warn logs are suppressed in JSON mode and errors go to stderr. The test checks one clean stdout line and no `exit`.
- `followup-list` reads only `openFollowupRegistry().list()`, never spawns or mutates, and calls `isOwnerProcessLive` only when an owner exists. Sort, filters, table and JSON shape match the spec.
- `listFollowups` goes only through `execBinary` and the `{ messages, data }` envelope, with no `~/.lumpcode` access. Duplicating the `ListedFollowup` type in recipes is unavoidable (`@lumpcode/cli` has no library entry).
- No cleanup or close logic is duplicated in `followup-close/main.ts`. Everything goes through `requestFollowupClose`, `runFollowupHost` and `forceCloseFollowup`.
- No code outside the change breaks a rule the spec adds. Only `followup-close` and the `followup-host` entry call `runFollowupHost`, and no other command launches hosts.
- No simplification left: `formatFollowupTable`, `toListed` and `cliMessages` are each used and minimal.
