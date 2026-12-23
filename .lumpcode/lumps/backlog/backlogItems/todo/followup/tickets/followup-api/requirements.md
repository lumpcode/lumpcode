# Requirements: Followup authoring API (`followup-api`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **31** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-host`, `git-input` |
| **Packages** | `@lumpcode/core` (`Followup*` types, export `createWorkflowRuntime` with `timeoutMillis: null`), `@lumpcode/cli` (primary: `LumpJsConfig.followup`, `defineConfig`, `validateLumpJsConfigFields`, `planLumpFromJsConfig`, `lump-plan`, `runLumpFromJsConfig` shared-mode warning, `createFollowupInput` wired into `followupHost`, transcript appending), `@lumpcode/cli-types` (re-export `Followup*` types + identical `defineConfig`), `@lumpcode/cli-utils` (inherits from `cli-types`). `@lumpcode/recipes` stays unchanged |

Implements umbrella decisions 1, 6, 8 to 14, 18 (in-process `close`/`onClose`), 19, 20, and 21 (transcript logging) from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

With `git-input` and `followup-host` in place, lump authors still cannot declare a `followup` function in `config.ts`, preview or validate it with `lump-plan`, or receive the typed `FollowupInput` runtime (`branch.isClosed()`, `contexts.ofCommit()`, reentrant `lock()`, shared `git`, persistent `once()`, per-followup `state`, `close()`, `onClose()`, resumed `context` sessions, and transcript output).

## Goals

1. Export all `Followup*` types from `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `lumpcode`, preserving `<V, RV, CV, L, C>` inference in `defineConfig` so `followup` sees typed `lumpVariables`, `contexts`, `result`, and `agent` options (`AgentOptionsOf<C>`).
2. Validate `followup` as a function in `validateLumpJsConfigFields` (rejecting string module paths) and report `followup` in `lump-plan`.
3. Warn once and continue without a followup in shared mode (`mode: 'shared'`).
4. Implement `createFollowupInput` and wire it into `followup-host`: `branch.isClosed()`, `contexts.ofCommit()`, reentrant `lock()`, `git`, persistent `once()`, per-followup `state`, `close()`, `onClose()`, followup-lifetime ephemeral session scopes, and transcript appending to `<lumpExecutionId>.log`.

## Non-goals

- CLI commands `followup-list` / `followup-close` and kit `listFollowups` (handled in `followup-commands`).
- Kit helpers `openPr` and `listenPrComments` (handled in `open-pr-once`).
- Changing `lump-sessions` registry schema or `sweepSessions` behavior.

## User stories / use cases

- As a lump author, I add `async followup({ branch, contexts, lock, git, once, state, close, onClose })` to `defineConfig(...)` with full TypeScript inference on `lumpVariables`, `context.variables`, `result.variables`, and `target.agent.session(...)` preset options.
- As a lump author, `contexts.ofCommit(sha)` maps both initial `LUMP:` marker commits and later `- LUMP followup:` commits back to the owning `FollowupContext`, even after a remote push that the local worktree has not fetched yet.
- As an operator, `lumpcode transcript <id>` (and `--follow`) shows the initial workflow output followed seamlessly by all followup activity (`log`, `agent`, `shell`, `git`).

## Proposed behavior and UX

### Public types (`packages/core/src/types/Followup.ts`)

Exact shapes from the Interfaces section of [../../requirements.md](../../requirements.md):
- `FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed'`
- `FollowupBranch = { readonly name: BranchName; readonly baseBranch: BranchName; isClosed(): Promise<boolean> }`
- `FollowupState = { get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>; set(key: string, value: JsonValue): Promise<void>; delete(key: string): Promise<void> }`
- `FollowupContext<CV, RV, AO> = { context: Context<CV>; result: ContextResult<RV>['result']; pushed: boolean; agent: Agent<AO> }`
- `FollowupContexts<CV, RV, AO> extends ReadonlyArray<FollowupContext<CV, RV, AO>> { ofCommit(sha: string): Promise<FollowupContext<CV, RV, AO> | undefined> }`
- `FollowupInput<V, RV, CV, AO>` and `FollowupFn<V, RV, CV, AO>`

Re-exported from `@lumpcode/core` (`packages/core/src/types/index.ts`) and `@lumpcode/cli-types` (`packages/apps/cli/cli-types/src/types.ts`).

### Config typing, validation, `lump-plan`, and shared mode

- `LumpJsConfig<V, RV, CV, C>` (`packages/apps/cli/src/types/LumpJsConfig.ts`) adds `followup?: FollowupFn<V, RV, CV, AgentOptionsOf<C>>`.
- `defineConfig` in both `packages/apps/cli/src/utils/defineConfig/main.ts` and `packages/apps/cli/cli-types/src/helpers/defineConfig.ts` stay identical and preserve `<V, RV, CV, L, C>` inference into `followup`.
- `validateLumpJsConfigFields`:
  - Add `'followup'` to `MODULE_PATH_FIELDS` (so passing a string triggers the 0.12 module-path error).
  - If `config.followup !== undefined && typeof config.followup !== 'function'`, fail with `'followup must be a function.'`.
- `planLumpFromJsConfig` (`PlanLumpOutput`) adds `followup: boolean` (`typeof jsConfig.followup === 'function'`). Human `lump-plan` output prints `followup: yes` when `data.followup` is `true` (omitted when `false` so existing outputs stay unchanged).
- Shared mode (`runLumpFromJsConfig`): when `localConfig.mode === 'shared'` and `typeof jsConfig.followup === 'function'`, log one warning (`Followup is not started in shared mode; continuing without followup.`) and proceed with the shared run normally.

### `createFollowupInput` (canonical owner: `packages/apps/cli/src/utils/createFollowupInput/main.ts`)

Wired into `followupHost` as the single builder of `FollowupInput`:

| Field | Contract |
| --- | --- |
| `branch` | `undefined` when `!record.pushed`. Otherwise `{ name: record.workBranch, baseBranch: record.baseBranch, isClosed }`. `isClosed()` returns `true` immediately when the local closed flag is set or `record.closeRequest` exists on disk; otherwise runs **one** `git ls-remote --heads origin refs/heads/<baseBranch> refs/heads/<workBranch>` (calling `refreshRemoteTrackingRefs` for `baseBranch` only if its remote sha differs from local `refs/remotes/origin/<baseBranch>`), with a **10 s in-process TTL and in-flight deduplication** so polling loops do not spam `origin`. If every pushed context is `finished` (`'merged'`) or the remote branch is gone (`'branchDeleted'`), writes `closeRequest`, schedules host closure through the **exact same `als.exit`-wrapped `scheduleClose` helper** as `close()` (so `git.push()` detecting closure from inside `lock()` drains `lock()` cleanly), and returns `true`; else `false`. On git/network error, logs a warning and returns `false` (never falsely closes). |
| `contexts` | Read-only array (with `.ofCommit(sha)` attached) built from `record.contexts`, preserving run order. Each entry has `{ context, result, pushed, agent }`. `agent` and `shell` are built via core's exported `createWorkflowRuntime` with `timeoutMillis: null` (no 2-hour process-wide deadline; per-call `timeoutMillis` and host `AbortSignal` still apply). `createCliAgent` uses the default command preloaded while holding the discovery slot and resolves any lazy project command tags opened later from `workspacePath/.lumpcode/commands/` -> `~/.lumpcode/commands/` -> installed presets (never from the released discovery slot). `onScopeEnd` registers on the host's close-phase scope list (**ephemeral sessions end on followup close**). |
| `contexts.ofCommit(sha)` | Async. Empty/whitespace `sha` -> `undefined`. Reads commit message via `git log -n 1 --format=%B <sha>` in `workspacePath`. If unknown locally and `record.pushed`, calls `refreshRemoteTrackingRefs({ projectRoot, branches: [record.workBranch], gitLock })` (outside git lock) and retries once; if still unknown, returns `undefined`. Resolution order: first matching context name from `LUMP: <lumpName> - <contextName>` (`contextNamesAfterLumpPrefix`), else first matching context name from `LUMP followup: <lumpName> - <contextName>` (`parseFollowupCommitContexts`), else `undefined`. Matches only contexts present in `record.contexts`. |
| `lumpVariables`, `projectRoot`, `workspacePath` | `record.lumpVariables`, tagged `ProjectRoot` (main worktree), tagged `WorkspacePath` (`record.workspacePath`). Authors read runtime files from `workspacePath` or `projectRoot`, never relative to `import.meta.url`. |
| `shell` | From core's `createWorkflowRuntime({ timeoutMillis: null, signal: hostSignal, ... })`, executing in `workspacePath` with step isolation (calls tracked via `followupRegistry.update`) and live output piped to the transcript. |
| `log(message)` | Appends a formatted line to the transcript (when enabled) and logs at `verbose` level to `worker.log`. |
| `lock(fn)` | Exclusive workspace mutex inside this host process, **reentrant** via `AsyncLocalStorage`: calls nested inside `fn` execute immediately without deadlocking; concurrent top-level callers queue FIFO. Once closed, refuses new top-level `lock()` entries (throws `Followup is closed`). Releases on return or throw. |
| `git` | Created via `createCliGit` (`role: 'followup'`, `pushedBranch: record.pushed ? record.workBranch : undefined`, `isClosedLocal` checking local flag + on-disk `record.closeRequest` with zero network, `isClosedRemote` running a fresh bypass-TTL live check outside `gitCommonDirLock` right before pushing `pushedBranch`, and `resolveContextName: (c) => c.context.name`). |
| `once(fn, key = 'default')` | Persisted in `record.once[key]` via `followupRegistry.update`. Validates `fn` result is JSON-serializable (rejects non-JSON values with a clear error and stores nothing). Concurrent in-process callers with the same `key` share one promise. Subsequent calls (same process or after relaunch) return a structured clone of the stored value without running `fn`. A throw/rejection stores nothing and clears the in-flight entry so retries run `fn`. A different `fn.toString()` on a key already seen in this process logs one warning naming `key`. |
| `state` | `get(key)` reads a structured clone of `record.state[key]` (or `undefined`). `set(key, value)` validates JSON-serializable and writes atomically under `acquireFollowupRecordLock` (serialized in-process). `delete(key)` removes the key atomically under `acquireFollowupRecordLock`. Stored separately from `once`. |
| `close()` | Sets local closed flag synchronously, persists `closeRequest: { reason: 'closed', requestedAt }` (if absent), schedules the host's close sequence **outside `lock`'s `AsyncLocalStorage`** (`als.exit`) so calling `close()` inside `lock()` drains the active `lock()` section and any in-flight `agent`/`shell` calls before running `onClose` and deleting the worktree, and resolves immediately without waiting for cleanup. Calling `close()` more than once is a no-op. `followup()` must return after registering listeners (never await `onClose` inside `followup()`). |
| `onClose(handler)` | Appends `handler` to the host's ordered close handler list. Handlers registered before `followup` resolves still run even if `close()` was already called. |

### Transcript appending

- When `jsConfig.writeTranscripts !== false`, the host opens `.lumpcode/lumps/<lumpName>/transcripts/<discoveryBranch>/<id>.log` via `prepareLumpTranscriptFile` (the same file the executor wrote for the run) and appends a header line (`--- followup started (pid <pid>) ---\n`) on each start/relaunch.
- `log()`, `agent` calls, `shell` calls, and `git` mutations append formatted output via `createLiveStepOutput`.
- Host lifecycle events (start, relaunch, config errors, backoff, close, cleanup) stay in `worker.log` under prefix `followup <id>`.

## Technical approach

1. **`packages/core/src/types/Followup.ts`** (new), **`packages/core/src/types/index.ts`**, **`packages/core/src/helpers/createWorkflowRuntime/main.ts`**, and **`packages/core/src/helpers/index.ts`**: define and export all `Followup*` types, export `createWorkflowRuntime`, and accept `timeoutMillis?: number | null` (`null` disables the 2-hour runtime deadline while keeping per-call `timeoutMillis` and `signal`).
2. **`packages/apps/cli/cli-types/src/types.ts`**, **`packages/apps/cli/src/types/LumpJsConfig.ts`**, **`packages/apps/cli/src/utils/defineConfig/main.ts`**, **`packages/apps/cli/cli-types/src/helpers/defineConfig.ts`**: wire `followup` into `LumpJsConfig` and re-export types while keeping both `defineConfig` copies identical.
3. **`packages/apps/cli/src/utils/validateLumpJsConfigFields/main.ts`**: add `'followup'` to `MODULE_PATH_FIELDS` and enforce function type.
4. **`packages/apps/cli/src/utils/planLumpFromJsConfig/main.ts`** and **`packages/apps/cli/src/commands/lump-plan/main.ts`**: expose `followup: boolean` in `PlanLumpOutput` and print `followup: yes` when true.
5. **`packages/apps/cli/src/utils/runLumpFromJsConfig/main.ts`**: log warning when shared mode runs a lump with `followup`.
6. **`packages/apps/cli/src/utils/createFollowupInput/main.ts`** (new) and **`packages/apps/cli/src/utils/followupHost/main.ts`**: implement `createFollowupInput` (`branch.isClosed`, `contexts.ofCommit`, reentrant `lock`, `git` via `createCliGit`, persisted `once`, `state`, `close`, `onClose`, `createCliAgent` with close-time `onScopeEnd`, transcript appending) and wire it into `followupHost`.

## Testing strategy

- **Type tests (`packages/apps/cli`)**:
  - `defineConfig` infers `V`, `CV`, `RV`, and `AgentOptionsOf<C>` inside `followup` (including `target.agent.session(...)` preset options and `git` assignability to `Git`).
- **Unit (`packages/apps/cli`)**:
  - `validateLumpJsConfigFields`: string module path fails with 0.12 error; non-function fails; function succeeds.
  - `planLumpFromJsConfig` / `lump-plan`: `followup: true` in JSON and `followup: yes` in human output; `followup: false` omits human line.
  - Reentrant `lock` + `close()` ALS drain: nested `lock` inside `lock` does not deadlock; two concurrent top-level callers serialize strictly FIFO; calling `close()` inside `lock()` drains the active `lock()` callback before running `onClose`/cleanup (never re-entering `lock()` mid-callback) and refuses new `lock()` entries once closed; exception releases the lock.
  - `createWorkflowRuntime({ timeoutMillis: null })`: does not install a 2-hour abort timer, while per-call `timeoutMillis` and host `signal` still abort calls cleanly.
  - `once`: concurrent callers share one call; persisted across simulated relaunch; rejection stores nothing and retries; non-JSON return rejects and stores nothing; different callback source text on same key warns once.
  - `state`: concurrent `set`/`get`/`delete` serialize cleanly, persist across relaunch, reject non-JSON values, and stay isolated from `once`.
- **Integration with real git fixtures in `os.tmpdir()` (`packages/apps/cli`)**:
  - `contexts.ofCommit(sha)`: matches `LUMP:` marker first, falls back to `- LUMP followup:` suffix, fetches pushed branch on unknown sha, returns `undefined` for human/rebased-away commits.
  - `branch.isClosed()`: returns `true` immediately after `close()` or `closeRequest`; uses one `ls-remote` (skipping `refreshRemoteTrackingRefs` when `baseBranch` hasn't moved) with 10 s in-process TTL/dedup; detects remote merge (`'merged'`) and remote branch deletion (`'branchDeleted'`) live; `git.commit` checks local closure only while `git.push` to `pushedBranch` runs a fresh check outside `gitCommonDirLock` and refuses once merged/deleted.
  - Ephemeral vs context sessions: `target.agent.session({ name: 'impl' })` resumes the workflow's `lifespan: 'context'` session (`resumed: true`); ephemeral sessions stay alive across multiple callbacks and delete on followup close (`onScopeEnd`).
  - Shared mode run with `followup`: logs warning and starts no host/record.
  - Transcript appending: followup `log()`, `agent`, and `shell` output appends to `.lumpcode/lumps/<lump>/transcripts/<discoveryBranch>/<id>.log` after the initial run's output.

## Acceptance criteria

- `defineConfig` types `followup` with inferred `lumpVariables`, `contexts`, `result`, and `agent` preset options; `validateLumpJsConfigFields` rejects non-function/string-path `followup`; `lump-plan` reports `followup`.
- Shared-mode runs with `followup` log one warning and start no followup.
- `once` and `state` persist JSON values atomically across host restarts, warn on differing `once` callback source for a seen key, and never store rejected or non-JSON values.
- `lock` is exclusive and reentrant; `contexts.ofCommit(sha)` resolves `LUMP:` then `LUMP followup:` (fetching on unknown sha); `branch.isClosed()` reflects both explicit close and live remote merge/deletion.
- Ephemeral followup sessions end on followup close (`onScopeEnd`), context sessions resume by name at the handed-over workspace path, and followup activity appends to `<lumpExecutionId>.log`.
- `createFollowupInput` delegates git operations solely to `createCliGit` and record persistence solely to `followupRegistry`.
