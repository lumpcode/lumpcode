# Requirements: Followup authoring API (`followup-api`)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **31** · ticket of `followup` |
| **Status** | Pending implementation |
| **Depends on** | `followup-host`, `git-input` |
| **Packages** | `@lumpcode/core` (`Followup*` types, export `createWorkflowRuntime` with `timeoutMillis: null`), `@lumpcode/cli` (primary: `LumpJsConfig.followup`, `defineConfig`, `validateLumpJsConfigFields`, `planLumpFromJsConfig`, `lump-plan`, `runLumpFromJsConfig` shared-mode warning, `createFollowupInput` wired into `followupHost`, transcript appending), `@lumpcode/cli-types` (re-export `Followup*` types + identical `defineConfig`), `@lumpcode/cli-utils` (inherits from `cli-types`). `@lumpcode/recipes` stays unchanged |

Implements umbrella decisions 1, 6, 8 to 14, 18 (in-process `close`/`onClose`), 19, 20, and 21 (transcript logging) from [../../requirements.md](../../requirements.md).

## Problem statement and motivation

With `git-input` and `followup-host` in place, lump authors still cannot declare `followup` in `config.ts`, validate or preview it in `lump-plan`, or receive the typed `FollowupInput` runtime (`branch.isClosed()`, `contexts.ofCommit()`, reentrant `lock()`, shared `git`, persistent `once()`, per-followup `state`, `close()`, `onClose()`, resumed `context` sessions, and transcript appending).

## Goals

1. Export all `Followup*` types from `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `lumpcode`, preserving `<V, RV, CV, L, C>` inference in `defineConfig` (`AgentOptionsOf<C>` as `AO`).
2. Validate `followup` as a function in `validateLumpJsConfigFields`, report it in `lump-plan`, and warn without starting a followup in shared mode.
3. Export `createWorkflowRuntime` from `@lumpcode/core` with `timeoutMillis: null` so followups reuse core's agent/shell runner and step isolation without a 2-hour process deadline.
4. Implement `createFollowupInput` and wire it into `followupHost` with transcript appending to `<lumpExecutionId>.log`.

## Non-goals

- CLI commands `followup-list` / `followup-close` and kit `listFollowups` (handled in `followup-commands`).
- Kit helpers `openPr` and `listenPrComments` (handled in `open-pr-once`).
- Changing `lump-sessions` registry schema or `sweepSessions` behavior.

## Proposed behavior and UX

### Public types (`packages/core/src/types/Followup.ts`)

Exact shapes from the Interfaces section of [../../requirements.md](../../requirements.md) (`FollowupCloseReason`, `FollowupBranch`, `FollowupState`, `FollowupContext<CV, RV, AO>`, `FollowupContexts<CV, RV, AO>`, `FollowupInput<V, RV, CV, AO>`, `FollowupFn<V, RV, CV, AO>`), re-exported from `@lumpcode/core` and `@lumpcode/cli-types`.

### Config typing, validation, `lump-plan`, and shared mode

- `LumpJsConfig<V, RV, CV, C>` adds `followup?: FollowupFn<V, RV, CV, AgentOptionsOf<C>>`. Keep `defineConfig` identical in `packages/apps/cli/src/utils/defineConfig/main.ts` and `packages/apps/cli/cli-types/src/helpers/defineConfig.ts`.
- `validateLumpJsConfigFields`: add `'followup'` to `MODULE_PATH_FIELDS` (string -> 0.12 module-path error), and reject non-function `followup` with `'followup must be a function.'`.
- `PlanLumpOutput` adds `followup: boolean`; human `lump-plan` prints `followup: yes` when true (omitted when false).
- Shared mode (`runLumpFromJsConfig`): when `localConfig.mode === 'shared'` and `typeof jsConfig.followup === 'function'`, log one warning (`Followup is not started in shared mode; continuing without followup.`) and continue normally.

### Long-lived runtime export (`@lumpcode/core`)

`createWorkflowRuntime` currently hardcodes a 2-hour `AbortSignal.timeout(TWO_HOURS_MS)`, which would abort every agent/shell call in followups older than 2 hours.
- Export `createWorkflowRuntime` from `packages/core/src/helpers/index.ts`.
- Accept `timeoutMillis?: number | null`: `null` disables the runtime-wide deadline while keeping per-call `options.timeoutMillis` and `signal` (the host's `AbortController`).

### `createFollowupInput` (`packages/apps/cli/src/utils/createFollowupInput/main.ts`)

Canonical builder wired into `followupHost`:

| Field | Contract |
| --- | --- |
| `branch` | `undefined` when `!record.pushed`. Otherwise `{ name: record.workBranch, baseBranch: record.baseBranch, isClosed }`. `isClosed()` returns `true` on local closed flag or on-disk `record.closeRequest`; else runs **one** `git ls-remote --heads origin refs/heads/<baseBranch> refs/heads/<workBranch>` (calling `refreshRemoteTrackingRefs` for `baseBranch` only if its remote sha differs from local `refs/remotes/origin/<baseBranch>`) with **10 s in-process TTL and in-flight deduplication**. If all pushed contexts are `'finished'` (`'merged'`) or `workBranch` is absent (`'branchDeleted'`), writes `closeRequest`, triggers closure via the same `als.exit`-wrapped `scheduleClose` helper as `close()`, and returns `true`; on git/network error logs warning and returns `false`. |
| `contexts` | Read-only array (with `.ofCommit(sha)` attached) in run order: `{ context, result, pushed, agent }`. Built with `createWorkflowRuntime({ timeoutMillis: null, signal: hostSignal, ... })`. `createCliAgent` uses the default command preloaded in the discovery slot and resolves any lazy project command tags from `workspacePath/.lumpcode/commands/` -> `~/.lumpcode/commands/` -> installed presets (never from the released discovery slot). `onScopeEnd` registers on the host's close-phase scope list (**ephemeral sessions end on followup close**). |
| `contexts.ofCommit(sha)` | Async. Empty/whitespace `sha` -> `undefined`. Reads `git log -n 1 --format=%B <sha>` in `workspacePath`. If unknown locally and `record.pushed`, calls `refreshRemoteTrackingRefs({ projectRoot, branches: [record.workBranch], gitLock })` (outside git lock) and retries once; still unknown -> `undefined`. Matches `LUMP: <lumpName> - <contextName>` first (`contextNamesAfterLumpPrefix`), else `LUMP followup: <lumpName> - <contextName>` (`parseFollowupCommitContexts`), scoped to contexts in `record.contexts`, else `undefined`. |
| `lumpVariables`, `projectRoot`, `workspacePath` | `record.lumpVariables`, tagged `ProjectRoot` (main worktree), tagged `WorkspacePath` (`record.workspacePath`). Authors read runtime files from `workspacePath`/`projectRoot`, not beside `import.meta.url`. |
| `shell` / `log` | `shell` comes from `createWorkflowRuntime({ timeoutMillis: null, ... })` in `workspacePath` (step isolation tracked via `followupRegistry.update`, output piped to transcript). `log(message)` writes to transcript (and `worker.log` at `verbose`). |
| `lock(fn)` | Exclusive workspace mutex inside this host, **reentrant** via `AsyncLocalStorage` (nested calls do not deadlock; concurrent top-level calls queue FIFO). Once closed, refuses new top-level entries (`Followup is closed`). Releases on return or throw. |
| `git` | Built via `createCliGit` (`role: 'followup'`, `pushedBranch: record.pushed ? record.workBranch : undefined`, `isClosedLocal` checking local flag + on-disk `record.closeRequest` with zero network, `isClosedRemote` bypassing the 10 s TTL outside `gitCommonDirLock` right before pushing `pushedBranch`, `resolveContextName: (c) => c.context.name`). |
| `once(fn, key = 'default')` | Persisted in `record.once[key]` via `followupRegistry.update`. Validates JSON-serializable return (rejects non-JSON, stores nothing). Concurrent in-process callers on `key` share one promise; subsequent calls (same process or after relaunch) return a structured clone without invoking `fn`. Throw/rejection stores nothing and clears in-flight entry so retries re-run. Different `fn.toString()` on a key seen in this process warns once naming `key`. |
| `state` | `get(key)` returns structured clone of `record.state[key]` (or `undefined`); `set(key, value)` validates JSON and writes atomically via `followupRegistry.update`; `delete(key)` removes atomically. Stored separately from `once`. |
| `close()` / `onClose(handler)` | `close()` marks local closed flag synchronously, persists `closeRequest: { reason: 'closed', requestedAt }` if absent, calls `scheduleClose` via `als.exit(...)`, and resolves immediately without waiting for cleanup (idempotent on repeat calls). `onClose(handler)` appends to the ordered handler list (handlers added before `followup` resolves still run even if `close()` was already called). `followup()` must return after registering listeners (never await `onClose`). |

Why `scheduleClose` runs inside `als.exit(...)` (prevents deleting the worktree mid-callback when `close()` or `git.push()` triggers closure inside `lock()`):
- Listener enters `lock(async () => { ... await close(); /* or git.push() sees branchDeleted */ ... })`
- Then `scheduleClose` runs outside `lock`'s `AsyncLocalStorage` (`als.exit`)
- So close waits for the active `lock()` section and in-flight `agent`/`shell` calls to finish (while refusing new `lock()` entries) before running `onClose` and removing the worktree

### Transcript appending

Appending to the run's existing `<lumpExecutionId>.log` keeps workflow and followup output in one timeline for `lumpcode transcript <id>`.
- When `jsConfig.writeTranscripts !== false`, opens `.lumpcode/lumps/<lumpName>/transcripts/<discoveryBranch>/<id>.log` via `prepareLumpTranscriptFile`, writes `--- followup started (pid <pid>) ---\n` on start/relaunch, and pipes `log`, `agent`, `shell`, and `git` output via `createLiveStepOutput`.
- Host lifecycle telemetry stays in `worker.log` under `followup <id>`.

## Technical approach

1. **`packages/core/src/types/Followup.ts`** (new), **`packages/core/src/types/index.ts`**, **`packages/core/src/helpers/createWorkflowRuntime/main.ts`**, **`packages/core/src/helpers/index.ts`**: export `Followup*` types and `createWorkflowRuntime` with `timeoutMillis?: number | null`.
2. **`packages/apps/cli/cli-types/src/types.ts`**, **`LumpJsConfig.ts`**, **`defineConfig`** (both copies): add `followup` field and re-export types.
3. **`validateLumpJsConfigFields`**, **`planLumpFromJsConfig`**, **`commands/lump-plan`**, **`runLumpFromJsConfig`**: validate `followup`, report `followup: boolean` / `followup: yes`, and warn in shared mode.
4. **`packages/apps/cli/src/utils/createFollowupInput/main.ts`** (new) and **`followupHost/main.ts`**: implement `createFollowupInput` and wire it into `runFollowupHost`.

## Testing strategy

- **Type tests (`packages/apps/cli`)**: `defineConfig` infers `V`, `CV`, `RV`, and `AgentOptionsOf<C>` inside `followup` (including `target.agent.session(...)` preset options and `git` assignability to `Git`).
- **Unit (`packages/core`, `packages/apps/cli`)**:
  - `createWorkflowRuntime({ timeoutMillis: null })`: no 2-hour abort timer; per-call `timeoutMillis` and `signal` still abort cleanly.
  - `validateLumpJsConfigFields` and `lump-plan`: string path, non-function, valid function, JSON and human output.
  - Reentrant `lock` + `als.exit` close drain: nested `lock` works; concurrent callers serialize FIFO; `close()` (or remote closure inside `git.push()`) inside `lock()` drains the callback before cleanup and refuses new `lock()` entries; exceptions release the lock.
  - `once` and `state`: concurrent dedup, relaunch persistence, non-JSON and rejection safety, callback-source warning, isolation between `once` and `state`.
- **Integration with real git fixtures in `os.tmpdir()` (`packages/apps/cli`)**:
  - `contexts.ofCommit(sha)`: `LUMP:` then `LUMP followup:`, remote fetch on unknown sha, `undefined` for human/rebased commits.
  - `branch.isClosed()`: local/record closure, single `ls-remote` + conditional `baseBranch` refresh + 10 s TTL/dedup, `git.commit` zero-network local check, `git.push` fresh check outside `gitCommonDirLock`.
  - Sessions: `target.agent.session({ name: 'impl' })` resumes workflow's `'context'` session (`resumed: true`); ephemeral sessions live across callbacks and end on followup close (`onScopeEnd`).
  - Shared mode with `followup` warns and starts none; transcript appends to `<lumpExecutionId>.log`.

## Acceptance criteria

- `defineConfig` infers `V`, `CV`, `RV`, and `AO` inside `followup`; `validateLumpJsConfigFields` rejects string/non-function `followup`; `lump-plan` reports `followup`; shared mode warns and starts none.
- `createWorkflowRuntime({ timeoutMillis: null })` runs followup `agent`/`shell` calls with no 2-hour runtime cap.
- `once` and `state` persist JSON atomically across restarts without caching errors or non-JSON values; `lock` is exclusive, reentrant, and drains cleanly via `als.exit` on close; `contexts.ofCommit` resolves `LUMP:` then `LUMP followup:`; `branch.isClosed()` deduplicates within 10 s while `git.push` runs a fresh check outside `gitCommonDirLock`.
- Ephemeral sessions end on followup close, context sessions resume by name, and followup activity appends to `<lumpExecutionId>.log`.
- `createFollowupInput` delegates git solely to `createCliGit` and persistence solely to `followupRegistry`.
