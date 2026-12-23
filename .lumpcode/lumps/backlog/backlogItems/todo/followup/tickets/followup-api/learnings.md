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

## Gap

- The only production file added is the `createFollowupInput` stub. Everything else is left for `impl`. The tests use local `*ForTest` types (`testing/testHelpers.ts`) and compile-at-runtime type probes, so they load before core's types exist.
- Choices the requirements leave open, pinned by these tests for `impl` to follow or change:
  - the `createFollowupInput` return shape (`markClosed`, `drain`, `onClose`);
  - the TTL is read from `Date.now()` (the test fakes only `Date`);
  - `log` output is checked in the transcript writer, not in `logger.info`;
  - the `once` source-change warning is matched by the key name in the message;
  - non-JSON values (`undefined`, functions, `BigInt`, `Map`, symbols) reject.
- `a followup closing itself on its first line…` already passes against the current host. It is skipped like the rest.
