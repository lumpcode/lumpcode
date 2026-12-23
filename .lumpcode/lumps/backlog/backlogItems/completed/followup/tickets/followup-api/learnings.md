# Learnings

## Expected

From `desc.yml` (stages `testImpl, impl`, depends on `followup-host` and `git-input`) and `requirements.md`. Neither this ticket nor the parent has a `testPlan.md` or `expect.yml`.

- `followup` in `LumpJsConfig` / both `defineConfig` copies, with `V`, `CV`, `RV` and `AgentOptionsOf<C>` inferred inside it. `Followup*` types exported from core, cli-types, cli-utils and `lumpcode`.
- `validateLumpJsConfigFields`: `followup` joins `MODULE_PATH_FIELDS`, and a non-function fails with `followup must be a function.`.
- `PlanLumpOutput.followup: boolean`, and human `lump-plan` prints `followup: yes`.
- Shared mode warns `Followup is not started in shared mode; continuing without followup.` and starts no followup.
- `createWorkflowRuntime` exported from core helpers, and `timeoutMillis: null` turns off the 2-hour deadline.
- `createFollowupInput` wired into `followupHost`, covering: `branch.isClosed()` (one `ls-remote`, 10 s TTL, in-flight dedup, `merged` / `branchDeleted`), `contexts.ofCommit()`, a reentrant FIFO `lock` that drains via `als.exit`, `git` through `createCliGit`, persistent `once` / `state`, `close` / `onClose`, ephemeral sessions that end on close, and transcript appending to `<id>.log`.
- testImpl stage: write skipped tests only.

## Landed

### testImpl

All new cases are `it.skip` (77 in the CLI, 5 in core). The CLI files load, typecheck and lint clean. No marker commit exists yet.

- `packages/core/src/helpers/createWorkflowRuntime/noDeadline.unit.test.ts`: the helpers export; no deadline signal with `null`; the run signal and per-call `timeoutMillis` still abort; a numeric deadline is kept.
- `packages/apps/cli/src/types/Followup.types.test.ts`: in-memory `ts.createProgram` probes for the `Followup*` exports across the four packages, the exact `FollowupInput` shape, `defineConfig` inference inside `followup` (including `claude-code` session options and `git` assignable to `Git`), `RV` in `contexts[].result`, a string `followup` rejected, and cli-types / cli-utils parity.
- `packages/apps/cli/src/utils/validateLumpJsConfigFields/followup.unit.test.ts`: function, absent, string (0.12 message) and non-function cases.
- `packages/apps/cli/src/commands/lump-plan/followup.unit.test.ts`: `followup: true/false` in `--json`, `followup: yes` (or no line) in human output, string and non-function failures.
- `packages/apps/cli/src/utils/runLumpFromJsConfig/followupSharedMode.unit.test.ts`: warns once, `followup` is never called, `runLump` still runs, no followup record; no warning without `followup`.
- `packages/apps/cli/src/utils/createFollowupInput/main.ts` + `index.ts`: a throwing stub that pins `createFollowupInput(input) → { input, markClosed, drain, onClose }`. Its input is `record`, `registry`, `projectRoot`, worker, `jsConfig`, `defaultCommandModule`, `logger`, `signal`, `scopeEnds`, `scheduleClose`, `liveStepWrite`.
- `packages/apps/cli/src/utils/createFollowupInput/testing/`:
  - `testHelpers.ts`: a real-git fixture (bare origin, main worktree, pushed `lump/fl/a` worktree, second clone), the registry record, and a `git` shim on `PATH` that counts `ls-remote` / `fetch` / `push`.
  - `lockAndClose.unit.test.ts`, `onceAndState.unit.test.ts`.
  - `branch.integration.test.ts`: `isClosed`, `git.commit` / `git.push` closure checks, and the push check running outside a held `gitCommonDirLock`.
  - `contexts.integration.test.ts`: record fields, `contexts`, `shell` / `log`, `ofCommit`.
- `packages/apps/cli/src/utils/followupHost/followupInput.integration.test.ts`: through the real `runFollowupHost`. It covers the input fields, `close()` inside `lock()` (order: close resolved → a late `lock` refused → section end → `onClose`, then cleanup), a followup that closes on its first line, `once` / `state` across a relaunch, transcript appending (`--- followup started (pid N) ---` on every launch, `log` and `shell` output, nothing with `writeTranscripts: false`), and a `context` session resumed by name. Ephemeral sessions survive across callbacks and are deleted on close, after `onClose`.

### impl

Working-tree change; the marker commit does not exist yet. Every `followup-api` test is unskipped and passes (CLI 1987/1987, core 407 with 5 skips from other tickets). `check-types` and `lint` are clean.

- Core: `types/Followup.ts` (new; the umbrella's `Followup*` interfaces), exported from `types/index.ts`. `createWorkflowRuntime` is exported from `helpers/index.ts` and accepts `timeoutMillis: null`, which creates no deadline signal, so `runtime.signal` is just the run signal.
- `types/LumpJsConfig.ts`: `followup?` field. `defineConfig` (both copies) needed no change. `cli-types/src/types.ts` re-exports the seven `Followup*` types; cli-utils and `lumpcode` get them through it.
- `validateLumpJsConfigFields`: `followup` added to `MODULE_PATH_FIELDS`, plus `followup must be a function.`. `planLumpFromJsConfig`: `followup: boolean`. `lump-plan`: `followup: yes`. `runLumpFromJsConfig`: the shared-mode warning.
- `utils/createFollowupInput/`:
  - `main.ts`: assembles the input. `requestClose(reason)` sets the local flag synchronously, writes `closeRequest` if there is none yet, and calls `scheduleClose` once through `als.exit`. `close()` and closure detected by `isClosed()` / `git.push` both go through it.
  - `lock.ts`: an `AsyncLocalStorage` FIFO mutex. It tracks entered sections and in-flight calls for `drain()`.
  - `persist.ts`: `once` / `state` / `assertJsonValue`.
  - `branch.ts`: one `ls-remote`, refreshing base only when it moved, then `getContextStatuses` (as `sweep.ts` does). Uses a 10 s TTL on `Date.now()` and an in-flight promise; `fresh()` backs `isClosedRemote`.
  - `contexts.ts`: one `createWorkflowRuntime({ timeoutMillis: null })` per context with a `createCliAgent` agent whose prompts are tracked through a session `Proxy`. A separate runtime (context `followup`) backs `shell`. Each `runtime.endScope` is pushed onto `scopeEnds`. `ofCommit` is implemented here too.
  - `git.ts`: an `execFile` stdout helper.
- `utils/followupHost/main.ts` calls `createFollowupInput`, passes its `markClosed` / `drain` / `onClose` / `scopeEnds` as the close hooks, and sets `scheduleClose` to `checkClose`. `followupHost/transcript.ts` (new) opens `<id>.log` and writes the start line.
- Size: about 500 new lines across the 7 new files, and about 190 lines changed in the rest.

## Gap

### testImpl

- The only production file added is the `createFollowupInput` stub. Everything else is left for `impl`. The tests use local `*ForTest` types (`testing/testHelpers.ts`) and compile-at-runtime type probes, so they load before core's types exist.
- Choices the requirements leave open, pinned by these tests for `impl` to follow or change:
  - the `createFollowupInput` return shape (`markClosed`, `drain`, `onClose`);
  - the TTL is read from `Date.now()` (the test fakes only `Date`);
  - `log` output is checked in the transcript writer, not in `logger.info`;
  - the `once` source-change warning is matched by the key name in the message;
  - non-JSON values (`undefined`, functions, `BigInt`, `Map`, symbols) reject.
- `a followup closing itself on its first line…` already passes against the current host. It is skipped like the rest.

### impl

- `git` output was left out of the transcript by impl; the review added it (see Review).
- The return shape pinned by testImpl was kept. `CreatedFollowupInput.input` is now typed `FollowupInput`.
- `isClosed()` returns `true` without network on an on-disk `closeRequest` but does not schedule the close itself; the external writer already signals the host. A missing record counts as closed in `isClosedLocal`.

## Adjustments

- `LumpJsConfig.followup` is typed in method syntax (`{ followup(input): Promise<void> }['followup']`), not as `FollowupFn`. With a plain property, `RV` sits contravariantly in `contexts[].result`, so a config whose workflow returns typed variables stopped being assignable to `LumpJsConfig<V>`. That broke cli-utils `defineHelpers.types.test.ts` D9. Core's `FollowupFn` is unchanged.
- Test fixes, the only test edits besides unskipping:
  - `Followup.types.test.ts` used `options: { permissionMode: 'acceptEdits' }`, which is not a `claude-code` preset option. It now uses `outputDetail: 'quiet'`.
  - `runFollowupHost.integration.test.ts` read the followup-host placeholder `input.isClosed()`, which is not part of `FollowupInput`. That case now detects closure with a refused `lock()`.
- The host's placeholder input fields (`signal`, `isClosed`) are gone; `followup` receives only the `FollowupInput` contract.

## Review

### Problems found and fixed

- **A stale lock context skipped the queue and the close (implementation error).** `lock.ts` treated any call carrying the lock's `AsyncLocalStorage` store as reentrant. Timers, listeners and promise callbacks started inside a section inherit that store, so once the section ended, their `lock()` calls ran right away, alongside the current holder. They also got past the `Followup is closed` check and were invisible to `drain()`. That breaks decision 9 (exclusive) and the close guarantees in decision 6 (new entries refused, drain before `onClose` and worktree removal). Fix: the store is now a per-section `{ active }` flag, cleared in `finally`, so leftover work queues as a top-level call. Two tests in `lockAndClose.unit.test.ts` fail without the fix: leftover work queues behind the holder, and is refused after close.
- **`git` activity did not reach the transcript (implementation error against an explicit spec line).** The requirements say `log`, `agent`, `shell` and `git` output is piped to `<id>.log`; impl listed `git` as a gap. Fix: `transcribeGit` in `createFollowupInput/git.ts` writes one transcript line per `fetch` / `commit` / `push`, failures included. It is applied only when a transcript is open. A new test in `branch.integration.test.ts` fails without it.
- **Timing flake in `followupInput.integration.test.ts` › `close() inside lock()` (test error).** Its late `lock()` fired on a fixed 150 ms timer, which under full-suite load ran before `close()`'s locked registry write resolved. It failed 1 run in 2 in the full suite. The late call now starts once `close()` has resolved, from a callback registered outside the section.
- **Simplification.** `followupHost/loadConfig.ts` `FollowupFn` now takes a `FollowupInput`, which removes the `as unknown as Record<string, unknown>` cast in `followupHost/main.ts`.

### Checked and sound

- Crash / kill -9: `closeRequest`, `once` and `state` are written through `registry.update` (atomic, under the record lock). A crash between `markClosed` and the write leaves no `closeRequest`, and the relaunched `followup` runs again (resumable). A crash after `fn` but before the `once` write re-runs `fn` (at least once, as decision 8 allows).
- Signals: SIGTERM aborts the host controller, which is every runtime's `signal` (no 2-hour deadline with `timeoutMillis: null`). Record and workspace are kept. Ephemeral sessions of a dead host are swept by `sweepSessions` (owner pid dead).
- Close order: `closeFollowupCleanup` runs drain → `onClose` → `scopeEnds` → context sessions → worktree, matching decision 6. `close()` before `followup` resolves waits for it (`runFollowup` only reacts to `closeRequested` afterwards).
- Another process: an external `closeRequest` makes `isClosed()` / `git.commit` refuse with no network (`isClosedLocal` reads the record), and `closeRequested.then(markClosed)` refuses new `lock()` entries.
- `git.push` runs a fresh `ls-remote` outside `gitCommonDirLock` (tested while another holder keeps the lock). `git.commit` does no network. Every mutation goes through `createCliGit`.
- No code outside the change loads `followup` in another process: only `followupHost/loadConfig.ts` reads `jsConfig.followup`, apart from validation, plan and the shared-mode check.
- TTL and in-flight dedup, conditional base refresh, `merged` / `branchDeleted`, network error → `false`: each has a real-git test.
- `ofCommit`: `LUMP:` before `LUMP followup:`, scoped to the run's contexts, one fetch for an unknown sha only when pushed, and a leading `-` rejected (no option injection).
- `once` / `state`: JSON validation, no caching of errors, concurrent dedup, relaunch persistence, separate maps: all tested.
- Spec ambiguities resolved consistently: `close()` awaits the record write (still before any cleanup); `isClosed()` on an on-disk `closeRequest` does not reschedule (the writer signals the host); a missing record counts as closed.
- Types: method-syntax `followup` in `LumpJsConfig` is required for `RV` assignability (see Adjustments); `defineConfig` infers inside it (type tests).
- Shared-mode warning, `followup must be a function.`, `followup` in `MODULE_PATH_FIELDS`, and `lump-plan` output each have tests.

