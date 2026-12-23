# Engine lifecycle

Execution order, failure reasons, history/transcripts, and process isolation in `@lumpcode/core` (`runLump` / `runContextList`) and CLI wrappers.

### Run & per-context lifecycle
- **Batch sequence**: `branchFn` → `setupWorkspaceFn` → per context (`headBeforeContext` → `workflow` → `gitCommitMessageFn` + `gitAddCommitFn`, or `gitDiscardFn` on `push: false`) → `gitPushFn` (once if any committed) → `teardownWorkspaceFn` (always runs after setup succeeds).
- **Failure outcomes (`RunLumpFailureReason`)**: `'aborted' | 'workflowThrew' | 'gitDiscardFailed' | 'gitAddCommitFailed' | 'workspaceTeardownFailed'`.
  - `push: false`: `defaultGitDiscardFn` / `makeGatedGitFns` reset to `headBeforeContext` (`git reset --hard && git clean -fd`, preserving ignored files / `once` outputs) and continue to remaining contexts; in `runExecutor`, if every context returns `push: false`, the run ends `nothingToDo`. Shared mode ignores `push` and uses `promptSharedRunReview` (`[c]` commits markers).
  - Throw or abort: skips commit, remaining contexts, and push. `gitAddCommitFn` failure/empty-string fails hard (`gitAddCommitFailed`); lone teardown failure sets `workspaceTeardownFailed` (keeping any earlier failure reason); a `gitPushFn` failure (Failure, failing command, empty string, throw) fails the run with `gitPushFailed` after teardown, so `runExecutor` never marks an unpushed branch `pushed`.
- **Reserved revalidation**: `RunLumpInput.contextNames` revalidates reserved contexts without re-ranking (`result.droppedContexts`). `workflowProjectRoot` keeps `WorkflowInput.projectRoot` on the main worktree when running inside an execution worktree.
- **`once(fn, key = 'default')`** (`packages/core/src/helpers/createOnce/main.ts`): batch-scoped memo. Concurrent callers share the promise; rejections delete the matching entry so retries re-run; a different callback source on a seen key warns once per batch; recursive `once` on the same key deadlocks.
- **Remote refresh & `--contextName` / `lump-plan`**: core `getToDoContextList` runs `refreshRemoteTrackingRefsFn` once (CLI passes locked `refreshRemoteTrackingRefs`) and soft-falls to all-`toDo` on failure in shared/`lump-plan`; worker executors hard-fail `"cannot read the remote state"` instead. `--contextName` enforces `toDo` + met `dependsOnContexts` without fallback. `lump-plan --plan` slices the remote `toDo` list (capped by `numberOfContextsPerBranch`); `--todoOnly` only filters printed `contexts`.

### Timeouts, streaming & outputs
- **Deadline & streaming**: `timeoutMillis` defaults to 2 h (`TWO_HOURS_MS`). `AbortSignal` kills in-flight calls and passes `signal` to `WorkflowInput` for user async work. A sole call promotes to streaming; overlapping calls buffer and flush per call. Concurrent prompts on one `sessionId` throw.
- **History (`keepHistory: true`)**: writes `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml` (`HistoryEntry` in `packages/core/src/types/HistoryEntry.ts`; `lumpHistoryFilePath`), sanitizes ANSI/C0 controls, warns without aborting on write error.
- **Transcripts (`writeTranscripts`, CLI-only)**: `lump > local > project` (omit = on); writes `<lumpExecutionId>.log` via `lumpTranscriptFilePath`. Live formatting (`liveStepOutput.ts`) respects layered `options.outputDetail` (`'loud' | 'quiet'`, default `'loud'`).
- **Branch & git defaults**: CLI default `lumpBranchName` uses `<contextName>` for 1 context or 8 chars of `lumpExecutionId` for batches. `LumpJsConfig` omits all git injectors (core-only; CLI wires `getGitCommitMessage` + `makeGatedGitFns`).

### Process execution, isolation & abort
- **`execBinary`** (`packages/core/src/helpers/execBinary/main.ts`): unwraps npm/yarn `.cmd` Node shims to `node <entry.js>` so multiline/backtick prompts avoid `cmd.exe` mangling; resolves on `'close'`; tree-kills on `timeoutMillis` or `AbortSignal`.
- **Step isolation**: workflow commands run with `stdio: ['inherit', 'pipe', 'pipe']` and per-call isolation (`systemdScope` via `systemd-run --user --scope` on Linux if available, else `processGroup` via `detached: true`), killed on exit/timeout/abort so reparented orphans cannot linger or hold stdout. `trackStepIsolation` SIGKILLs live groups/scopes on `process.on('exit')`; executors also record them in `ExecutorLeftovers`.
- **Manual `run` interrupt & helpers**: `installRunAbortHandlers` (1st Ctrl-C aborts, 2nd or 5 s grace force-exits `130`, sibling watchdog SIGKILLs blocked loops); `killProcessTree`, `isProcessAlive`, and `nodeErrnoCode` live in `@lumpcode/core` (CLI imports from core).
