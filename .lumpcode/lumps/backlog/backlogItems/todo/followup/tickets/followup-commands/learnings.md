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

## Gap

- The live-host close test runs `runFollowupHost` **in the test process**, listening on real `process` signals, instead of a detached `followup-host` (a detached host needs the ncc bundle). The hung host is a separate stand-in process, so `--force` SIGKILL never targets the test process.
- The tests pin choices the requirements leave open:
  - The wait injection is named `followupCloseWaitMs` on the command's `Injections`.
  - A busy inline run whose lock holder never finishes returns `closing` when the wait ends.
- Nothing checks the `lumpcode` (cli-meta) re-export directly. It re-exports `@lumpcode/recipes` wholesale, so the test only checks the recipes package root.
- The acceptance criterion "never reads `~/.lumpcode/workers/`" is covered by behavior only: the fake-binary project has no registry files. No test inspects the source.
