# Requirements: Followup (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **32** · umbrella |
| **Status** | Specified, pending implementation |
| **Depends on** | — (builds on the completed `orchestration-rearch`, `lean-api` and `lump-sessions` contracts) |
| **Packages** | `@lumpcode/core` (followup and `Git` types, `gitPushFailed` failure reason, exported `createWorkflowRuntime` with `timeoutMillis: null`), `@lumpcode/cli` (followup registry, host, supervisor relaunch, orchestrator tick sweep, worktree handover, commands), `cli-types` / `cli-utils` (types), `@lumpcode/recipes` (kit `openPr`, `listenPrComments`, `listFollowups`) |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump that pushes nothing and lives in its followup. Every ticket keeps it buildable |
| **Decided** | 2026-12-05/07, grilled. Amended 2026-12-18 (one followup per run, pushed or not; `close` / `onClose`; shared `git` input; sessions by `lifespan: 'context'`; `followup-list` / `followup-close`) and 2026-12-22 (shared mode excluded; non-failed runs only; worker-local record and ownership; per-followup `state`; `branch.isClosed()`; discovery-slot config load; supervisor relaunch + orchestrator tick closed-branch sweep at 30 s; followup-lifetime ephemeral sessions; transcript appending; `postTeardownWorkspace*` / `openPrPostTeardown` removed via top-level `remove-post-teardown-hook` after nightly pin; provider-neutral `openPr` `id`) |

This file is the **canonical contract** for the tickets under `tickets/`. It builds on the completed `lean-api` contract (normalized workflow results, workflow `once`, per-context `push`), the `lump-sessions` contract (named sessions, `lifespan: 'context'`, the session registry and its deletion), and the `orchestration-rearch` worker (supervisor, orchestrator, execution worktrees, `LumpExecution`). It does not restate them.

## Problem statement and motivation

A context's work does not end at `git push`. Review comments, a failed CI, a change asked in a chat: all land after the run, on the pushed branch. Today an operator handles them by hand or starts another lump that knows nothing about the original run; the agent sessions that wrote the code are gone, or are kept but nothing reacts with them.

`followup` is the third work function of a lump, after `contexts` and `workflow`. On a dedicated run it starts once, after every workflow of the run has ended normally and its pushes are done, opens whatever listeners the author wants, and lives until the pushed branch is merged or deleted, or, for a run that pushed nothing, until it is closed. It isolates these side effects in their own process and survives crashes.

```ts
export default defineConfig({
  contexts,
  async workflow({ context, agent }) {
    const impl = await agent.session({ name: 'impl', lifespan: 'context' });
    await impl.prompt(`Implement ${context.name}`);
  },
  async followup({ branch, contexts, workspacePath, lock, git, once, state, close, onClose }) {
    // Nothing pushed: the author decides whether this run needs a listener.
    if (branch === undefined) return close();
    const pr = await once(
      () => openPr({ provider: 'github', branch, contexts, workspacePath }),
      'open-pr',
    );
    listenPrComments(
      { provider: 'github', prId: pr.id, branch, workspacePath, state, onClose },
      async (comment) => {
        if (await branch.isClosed()) return;
        await lock(async () => {
          const target = await contexts.ofCommit(comment.commitSha);
          if (target === undefined) return;
          const impl = await target.agent.session({ name: 'impl' });
          await impl.prompt(`Address: ${comment.body}`);
          await git.commit({ message: `Address review ${comment.id}`, context: target });
          await git.push();
        });
      },
    );
    onClose(async ({ reason }) => {
      await postToChat(`${branch.name}: ${reason}`);
    });
  },
});
```

## Goals

1. A lump reacts to events on its pushed branch (review comments, chat requests, anything with a listener) with the same agent sessions that wrote the code.
2. A followup survives a crash or a restart of its process: it is registered on the worker and relaunched by the supervisor.
3. The end of a followup (its pushed branch merged or deleted, or an explicit close) runs the author's handlers, then frees every resource the followup held: ephemeral and context sessions, workspace, local branch, record, process.
4. A run that pushes nothing can have a followup too: a long-lived listener that the author closes (the coordinator lump pattern).
5. Every git mutation of a followup goes through Lumpcode (git lock, no force unless requested, context suffix), so status and markers stay right.

## Non-goals

- Lumpcode polling GitHub or any other provider. Listeners are the author's code or recipe kit helpers (`listenPrComments`, `openPr`); the CLI stays unlinked to any git host.
- A queue on `prompt`, `shell` or `git`. Only `lock` serializes; outside it, concurrent events are the author's risk.
- Moving a followup to another worker. Followups, their workspaces and their sessions stay on the worker that ran them.
- Windows (no process groups). A followup on Windows is not started, with a warning.
- A status store. The followup registry is a job record; git decides when a branch is closed.
- Shared mode. Shared `lumpcode run` never starts a followup (it logs a warning).
- A config watcher for a running host. Config changes do not stop an existing followup; a host reloads config when it starts or is relaunched.
- A shared or global author state store. `state` is per followup; cross-followup or cross-lump state stays author-owned.
- The session registry itself (names, lifespans, deletion). This umbrella only closes followups, which ends their ephemeral sessions (`onScopeEnd`) and deletes their contexts' context sessions.
- Regular CLI commands relaunching dead hosts. Only the project supervisor relaunches dead hosts (and `run` / executor spawns a new followup at the end of a dedicated run).

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **One followup per run** (one `LumpExecution`), dedicated runs only, not per branch or per context. Its input carries every context of the run that ran, each with its normalized workflow result, whether it was pushed, and an agent. Several contexts per run stay supported. On a worker a run pushes at most one branch. Its id is the run's id (the `LumpExecution` id, `le-...`). |
| 2 | **Hosted in a detached process per followup**, spawned at the end of a dedicated run whose lump has a `followup`, when at least one context ran and no workflow threw, aborted, or failed push (`pushBranchChanges` fails `runLump` with `'gitPushFailed'`, so every ran context ended `pushed` or `notPushed` and pushes succeeded). Keyed off `contextResults` after a successful `runLump`, not `LumpExecutionResult.status` (an all-`notPushed` run still spawns its followup). Not spawned for zero ran contexts, pre-workflow failures, push failures, cancelled/aborted runs, shared mode (decision 20), or Windows (logs a warning). When dedicated `lumpcode run` hands over with no live supervisor (`listLiveWorkerProcessLockHolders` empty), it logs a warning pointing to `lumpcode start` and `lumpcode followup-close <id>`. A followup that wants nothing for a run closes itself at once (decision 18). |
| 3 | **Registered on the worker** as one JSON record per followup: `~/.lumpcode/workers/<project>/followups/<id>.json` (the single desired state). The record holds `version`, `id`, `lumpName`, `discoveryBranch`, `baseBranch`, `workBranch` (always, even when nothing was pushed), `pushed` boolean, `workspacePath`, `lumpVariables`, `contexts` (full context including variables, normalized result, `pushed`), `startedAt`, persisted `once` values and `state`, host owner `{ pid, startId }`, `lastStartedAt`, live tracked calls (`{ pgid, startId }` or `{ scope }`), supervisor-owned backoff/dormant metadata, and optional `closeRequest` (`{ reason, requestedAt }`). **Single-reconciler model:** `runFollowupHost` (guarded by `locks/followupHosts/<id>/`) is the sole lifecycle executor for starting and closing; **only the project supervisor relaunches dead hosts** (every 30 s, no network, sole owner of 5 s to 5 min backoff reset after 10 min uptime, including `SIGKILL`/OOM) and kills dead hosts' leftover calls/scopes; regular CLI commands never launch hosts (except dead-host `followup-close` running `runFollowupHost` directly). A handed-over worktree is kept while its followup record exists (decision 15). |
| 4 | **`followup` returns `Promise<void>`**, no cleanup function. `followup()` registers listeners (timers, webhooks, `listenPrComments`) or calls `return close()` and must return within `FOLLOWUP_INIT_TIMEOUT_MS` (5 min; hanging past 5 min logs an error and exits `1`); it must never await `onClose`. When the host dies, the OS frees in-process resources and Lumpcode kills the host's process group and tracked calls/scopes; external registrations (webhooks) must survive a restart anyway. `followup` may therefore be called several times for one run and must be safe to call again. |
| 5 | **`followup` is always called** when the current config has one, even when a relaunch finds `closeRequest` already set; Lumpcode then closes it right after `followup` resolves normally. If `followup` throws while `closeRequest` is already set (e.g. `openPr` on a deleted branch), log a warning and still proceed to close cleanup (running any `onClose` handlers already registered) so close always converges. A config without `followup` is handled by decision 21. |
| 6 | **`onClose(handler)`** is registered inside `followup`, as any listener. Handlers get `{ reason: 'merged' \| 'branchDeleted' \| 'closed' }` and run in registration order, after `followup` has resolved normally, **at least once** (a host that dies during a handler is relaunched and fires again). A rejected `followup` without `closeRequest` is a host failure (decision 21), not a close. Close sequence: mark closed (`isClosed()` true, `git` refuses writes to pushed branch, new `lock()` entries refused) -> exit `lock`'s `AsyncLocalStorage` and drain any active `lock()` / in-flight `agent`/`shell` calls -> run `onClose` handlers in registration order -> end ephemeral agent scopes (`onScopeEnd`) -> delete the run contexts' `lifespan: 'context'` sessions scoped to `normalized(cwd) === normalized(workspacePath)` -> remove the worktree and local branch -> kill tracked calls/scopes -> remove the record **last** (and prune its empty per-id lock dirs) -> host exits. A crash at any step is retried because the record remains until the end. |
| 7 | **When a followup closes.** With at least one pushed context, the pushed branch decides: every pushed context is `finished` (existing status logic; reason `'merged'`), or the branch is gone from `origin` without that (`'branchDeleted'`). Contexts not pushed play no part. With no pushed context there is no branch and no status to watch: the followup lives until closed explicitly (decision 18, `'closed'`), which also ends a pushed followup early. `branch.isClosed()` is an async live check (one `ls-remote` for `[baseBranch, workBranch]`, conditional `baseBranch` refresh, 10 s in-process TTL/dedup), true once closure is requested or detected. Closed-branch detection runs in **one pass inside the orchestrator tick (every 30 s)**, reusing `ls-remote --heads origin`, guarding `'branchDeleted'` with `startedAt < lsRemoteStartedAt` (so freshly pushed followups are never killed by an older snapshot), and refreshing `baseBranch` only when its remote sha changed. |
| 8 | **`once(fn, key = 'default')`**, persisted per followup in the record. Accepts `() => MaybePromise<T>` (`T extends JsonValue`). The first successful call with a key stores `fn`'s value (JSON only) and later calls, in this process or after a relaunch, return it without running `fn`. A throw stores nothing. A different callback (different source text) on a key already seen in the same process logs a warning naming the key. |
| 9 | **`lock(fn)`**: an exclusive section on the followup's workspace, reentrant (calls made inside do not wait on it; `AsyncLocalStorage`). Outside `lock`, `prompt`, `shell` and `git` run directly. |
| 10 | **`git` is the shared git input** (ticket `git-input`), the same `Git<C>` interface in `WorkflowInput` (`Git<never>`) and `FollowupInput` (`Git<FollowupContext<CV, RV, AO>>`): `git.fetch(refs?)`, `git.commit({ message, context? })` and `git.push({ to?, force? })` are the only git mutations. `git.fetch` follows the no-network-under-lock rule (mirror refs outside lock, then `refreshRemoteTrackingRefs`). `commit` and `push` hold the git lock only while they run, never across an agent turn; `push` enforces `DEFAULT_GIT_NETWORK_TIMEOUT_MS` (10 min). In `followup`, `git.commit` checks local/record closure only (zero network), while `git.push` to `pushedBranch` runs one fresh live closure check *outside* `gitCommonDirLock` right before pushing so a branch merged/deleted mid-turn is never resurrected. `add -A`, no empty commit (`{ committed: false }`), push `HEAD:refs/heads/<to>` without force unless `force: true`. `to` defaults to the run's pushed branch in `followup` (required when nothing was pushed), and is required in `workflow` (refusing the run's own work branch). In **shared mode**, `git.fetch` runs normally (mirror-ref refresh only), `git.commit` logs a warning and returns `{ committed: false }`, and `git.push` logs a warning and no-ops. Reads (`git log`, `git diff`) and local merge/rebase stay free in `shell`. |
| 11 | **A commit for a context ends its first line with `- LUMP followup: <lump> - <context>`** (`Address review 123 - LUMP followup: backlog - add-user-endpoint`; multi-line messages append the suffix to line 1). It never contains `LUMP: `, so status and the open-branch count ignore it; a test locks that. It is read anywhere in the message, like the marker, so it survives rebase and squash. |
| 12 | **`contexts.ofCommit(sha)`** (async): the context whose `LUMP:` marker the commit carries, else the one its `LUMP followup:` suffix names, else `undefined` (a branch-level or human commit). An unknown sha fetches the pushed branch first via `refreshRemoteTrackingRefs` (outside the git lock). After a rebase, comments may point to shas that are gone: `undefined`. |
| 13 | **Sessions come from `lump-sessions`.** In the followup, `contexts[i].agent.session({ name })` picks up the session the workflow created with `lifespan: 'context'` for `(lump, context, name)`, or creates one (`resumed: boolean`). It works because the handed-over workspace keeps the same path. **Ephemeral session scope**: followup agents end their ephemeral scopes (`onScopeEnd`) at followup close (one scope per followup host lifetime; works identically inside and outside `lock()`; dead hosts' ephemeral sessions are swept by `sweepSessions`; authors may call `session.delete()` for one-shot anonymous sessions). |
| 14 | **Sessions live by `lifespan`, not by followup.** A workflow that wants its followup to pick up a session creates it with `lifespan: 'context'` (ephemeral sessions are deleted when each workflow ends). Context sessions end when idle past `maxIdleDays`, when the followup bound to `(lump, context, cwd)` closes (decision 6), or when seen `finished` with no active followup holding that `(lump, context, cwd)` (`sweepSessions` skips `contextFinished` while an active followup holds it so sessions are never yanked mid-callback or before `onClose`). |
| 15 | **The workspace is handed over.** With a `followup`, a dedicated run does not remove its execution worktree, pushed or not: the host takes it, already prepared, and it lives until the followup closes. A host that finds it missing (reboot, crash) recreates it at the same path from `origin/<workBranch>` (when `pushed: true`) or `origin/<baseBranch>` (when `pushed: false`), and runs `copyEnvFiles` and `refreshCommand` just like `runExecutor`; when `closeRequest` is already set and `origin/<workBranch>` is gone, close skips recreation instead of failing. While a followup record exists, `claimExecutionWorktreePath`, `killExecutionLeftovers`, `removeStaleExecutionWorktrees`, `pruneLocalBranches`, and `lumpcode clean` never remove its worktree or local branch. Without a `followup`, the worktree is removed at the end of the run, as today. |
| 16 | **The workspace teardown hook is removed in `0.12.0`.** `postTeardownWorkspaceFn`, `postTeardownWorkspaceCommand`, `openPrPostTeardown`, and `PostSetupWorkspaceFnInput` / `PostTeardownWorkspaceFn` are removed once `followup` and `openPr` ship in a pinned nightly (top-level ticket `remove-post-teardown-hook`, `dependsOn: [followup]`). Post-push actions (including opening a PR) always live in `followup`; a lump that needs no listener calls `return close()`. |
| 17 | **Opening a PR and review comments.** Kit `openPr` is idempotent (checks for an open PR for `(head, base)` first), returns `{ id: string; url: string; created: boolean }` (provider-neutral `id`, JSON-serializable for `once()`), and throws on provider failure so `once()` retries. Kit `listenPrComments` polls provider review comments (giving `commitSha` for `contexts.ofCommit`), deduplicates handled comment ids in `state`, and stops when `branch.isClosed()`. Once a nightly ships `openPr`, `.lumpcode/templates/main.ts` wraps any lump's `followup` in a parent `followup` that opens the PR via `once(..., 'template-open-pr')` (when `branch !== undefined`) and calls `config.followup(input)` if present or `close()` immediately otherwise (done in `remove-post-teardown-hook`). |
| 18 | **Closing and listing followups.** Inside, `close()` marks the followup closed immediately (`isClosed()` true) and resolves immediately without waiting for cleanup. Closure work (decision 6) runs after `followup` resolves normally and any active `lock()` / in-flight calls drain; `return close()` is safe. Outside, `lumpcode followup-list` (`--lump`, `--context`, `--json`) lists registered followups, and `lumpcode followup-close <id>` (`--force`, `--json`) closes one: a live host is signalled (`closeRequest` + `SIGUSR1`) and waited on up to 30 s (reporting if still finishing); with no live host, `followup-close` runs `runFollowupHost` directly (single code path under `locks/followupHosts/<id>/`); `--force` SIGKILLs live host/calls, acquires `locks/followupHosts/<id>/`, skips handlers, and cleans up immediately. Kit `listFollowups` calls `lumpcode followup-list --json` without reading registry files directly. |
| 19 | **Per-followup state.** `state.get(key)`, `state.set(key, value)` and `state.delete(key)` read and mutate a JSON key-value map stored in the followup record (separate from `once`). Calls are async; writes are serialized and atomic under the record lock; values are `JsonValue` only. It survives host crashes and relaunches, and is cleared when the followup closes. Cross-followup or cross-lump state stays author-owned at a project path. |
| 20 | **Shared mode never starts a followup.** Shared `lumpcode run` runs in the user's checkout with no worktree, no push and no run id; when the lump config has a `followup`, it logs one warning and continues without one. Dedicated `lumpcode run` and worker runs behave as this contract specifies. |
| 21 | **Host config, logs, and failure.** Host start and every relaunch borrow a discovery worktree slot (`ensureDiscoveryWorktreeLatest`, `poolSize` from `resolveWorkerCapacity`) at `origin/<discoveryBranch>`, load/transpile the lump config and preload default `agent.command`, and always release the slot in `finally` before calling `followup` or close cleanup (lazy project commands resolve from `workspacePath/.lumpcode`; `followup` reads runtime files from `workspacePath`/`projectRoot`, not beside `import.meta.url`). If `origin/<discoveryBranch>` was deleted (e.g. a merged `feature/*` coordinator branch) and `workspacePath` exists, fall back to loading `config.ts` from `workspacePath/.lumpcode` with a warning. A running host keeps the code it loaded: config changes on `origin/<discoveryBranch>` do not stop it. If a relaunch finds no `followup` in the current config, the host exits without running and marks the record dormant, keeping workspace, sessions, `once` and `state` (log a warning); if `followup` returns later, the supervisor relaunches it. Removing `followup` is not a stop mechanism. An invalid config, throwing `followup` (without `closeRequest`), 5-min init timeout, unhandled rejection, or `SIGKILL`/OOM is a host failure: keep record/workspace/`once`/`state`, and the supervisor relaunches with capped backoff (5 s to 5 min, reset after 10 min uptime). `disabled: true` does not stop existing followups. `stop`, `stop --force` and `restart` leave live hosts running; while stopped no relaunch or closed-branch sweep happens, and the next `start` resumes management. Followup activity (`log`, `agent`, `shell`, `git`) appends to the run's existing `<lumpExecutionId>.log` transcript (when `writeTranscripts !== false`; `retainLumpcodeLogs` preserves transcripts with an active followup record); host lifecycle events log to `worker.log` under `followup <id>`. |

## Interfaces

Aligned with `@lumpcode/core` (`JsonValue`, `JsonObject`, `MaybePromise`, tagged `BranchName`, `ProjectRoot`, `WorkspacePath`, and generic parameter order `<V, RV, CV, AO>` matching `WorkflowFn` and `LumpJsConfig`):

```ts
export interface FollowupInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> {
  /** The pushed branch; undefined when the run pushed nothing. */
  branch: FollowupBranch | undefined;
  contexts: FollowupContexts<CV, RV, AO>;
  lumpVariables: V;
  projectRoot: ProjectRoot;
  /** The run's workspace, handed over; recreated at the same path if missing. */
  workspacePath: WorkspacePath;
  shell: Shell;
  log: (message: string) => void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  /** Shared with WorkflowInput (ticket git-input); `to` defaults to the pushed branch here. */
  git: Git<FollowupContext<CV, RV, AO>>;
  once<T extends JsonValue>(fn: () => MaybePromise<T>, key?: string): Promise<T>;
  state: FollowupState;
  /** Marks the followup closed now; resolves immediately (decision 18). */
  close(): Promise<void>;
  onClose(handler: (input: { reason: FollowupCloseReason }) => MaybePromise<void>): void;
}

export type FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed';

export interface FollowupBranch {
  readonly name: BranchName;
  readonly baseBranch: BranchName;
  /** Live check: true once closure is requested or detected (decision 7). */
  isClosed(): Promise<boolean>;
}

export interface FollowupState {
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
  set(key: string, value: JsonValue): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Git<C = never> {
  fetch(refs?: string[]): Promise<void>;
  commit(input: { message: string; context?: C }): Promise<{ committed: boolean }>;
  push(input?: { to?: string; force?: boolean }): Promise<void>;
}

export interface FollowupContext<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> {
  context: Context<CV>;
  /** The workflow's normalized result, JSON (lean-api). */
  result: ContextResult<RV>['result'];
  /** false: the workflow returned push: false (no marker on the branch). */
  pushed: boolean;
  /** Bound to this context; default command options typed by AO; sessions by name (decision 13). */
  agent: Agent<AO>;
}

export interface FollowupContexts<
  CV extends JsonObject = JsonObject,
  RV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> extends ReadonlyArray<FollowupContext<CV, RV, AO>> {
  ofCommit(sha: string): Promise<FollowupContext<CV, RV, AO> | undefined>;
}

export type FollowupFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  AO extends JsonObject = JsonObject,
> = (input: FollowupInput<V, RV, CV, AO>) => Promise<void>;
```

### Host lifecycle

**Identity (stable for the whole followup)**

- `id` is the run's `LumpExecution` id (`le-...`), unchanged across every relaunch.
- Record: `~/.lumpcode/workers/<project>/followups/<id>.json`.
- Host process: detached (`followup-host` internal entry), its own process group; each launch stores owner `{ pid, startId }` in the record. Liveness always checks `pid` + `startId`, so a reused pid is never mistaken for the host.
- Workspace stays at `.lumpcode/worktrees/<workBranch>/`; context sessions resume by `(lump, context, name)` in that same path.
- `followup-list`, `followup-close <id>` and `lumpcode transcript <id>` all use the same `id`.

**What spawns one**

- The executor, at the end of a dedicated run that satisfies decision 2, after the push phase. Not for zero-ran-context runs, pre-workflow failures, cancelled/aborted runs, shared mode, or Windows.
- It writes the record, spawns the detached host, and hands over the worktree (skipping worktree removal) before the executor exits.
- Host start and relaunch borrow a discovery worktree slot at `origin/<discoveryBranch>` (`ensureDiscoveryWorktreeLatest`), load/transpile the lump config, release the slot, and call `followup`; nothing pushed -> `branch: undefined`.

**What relaunches one**

- Only the project supervisor (every 30 s, no network) relaunches a dead host whose record is not dormant, with 5 s to 5 min backoff (reset after 10 min healthy uptime), killing dead calls/scopes first. Regular CLI commands never launch hosts.
- Config changes do not restart or stop a running host. A relaunch that finds no `followup` in the current config marks the record dormant; if `followup` returns later (when discovery branch head changes or on check), the supervisor relaunches it.
- `stop`, `stop --force` and `restart` leave live hosts running; while stopped no relaunch or closed-branch sweep happens; the next `start` resumes management.
- `SIGTERM` without `closeRequest` exits the host without running `onClose` or removing the record/worktree, so reboot/restart relaunches cleanly. A crash at any cleanup step is retried because the record is removed last.

**What ends one**

- **Automatic, pushed branch only (orchestrator tick, every 30 s):** every pushed context is `finished` -> `'merged'`, or the branch is gone from `origin` -> `'branchDeleted'`. A followup with nothing pushed only ends explicitly.
- **Explicit, any followup:** `close()` inside, or `followup-close <id>`. Removing `followup` from config is not a stop.
- **Close signalling:** external callers (orchestrator tick, `followup-close`) write `closeRequest: { reason, requestedAt }` atomically into the record and send `SIGUSR1` to a live host (re-checking `pid + startId`); hosts also run a lightweight 5 s fallback poll on their record in case `SIGUSR1` was missed during startup.
- **Close sequence:** mark closed (`isClosed()` true, `git` refuses writes to pushed branch, new `lock()` entries refused) -> exit `lock`'s ALS and drain any active `lock()` / in-flight calls after `followup` resolves normally -> `onClose` handlers in registration order -> end ephemeral agent scopes (`onScopeEnd`) -> delete the run contexts' `lifespan: 'context'` sessions scoped to `normalized(cwd) === normalized(workspacePath)` -> remove worktree and local branch -> kill tracked calls/scopes -> remove record last (and prune empty per-id lock dirs) -> host exits.

## Tickets

| Order | Ticket | Priority | Depends on | Delivers | Depth |
| --- | --- | --- | --- | --- | --- |
| 1 | `git-input` | 29 | — | Decision 10, 11: shared `Git<C>` in core & cli-types, `WorkflowInput.git` (dedicated + shared dry-run), `- LUMP followup:` suffix & status/open-branch isolation tests | Specified |
| 2 | `workspace-handover` | 29 | — | Decision 15: worktree handover at run end when lump has `followup` (pushed or not), cleanup/claim/prune preservation guard, missing worktree recreation (`copyEnvFiles` + `refreshCommand`) | Specified |
| 3 | `followup-host` | 30 | `workspace-handover` | Decisions 2 to 5, 7, 15, 21: worker record, detached `followup-host` entry, discovery-slot config load, supervisor relaunch/backoff (30 s, no network), orchestrator tick closed-branch sweep (30 s), close sequence (`closeRequest` + `SIGUSR1`), transcript retention guard, Windows skip | Specified |
| 4 | `followup-api` | 31 | `followup-host`, `git-input` | Decisions 1, 6, 8 to 14, 18 to 21: `followup` in `LumpJsConfig` / `defineConfig` / validation / `lump-plan`, full `FollowupInput`, followup-lifetime ephemeral scope, shared-mode warning, transcript appending to `<id>.log` | Specified |
| 5 | `followup-commands` | 32 | `followup-api` | Decision 18: `followup-list` (`--lump`, `--context`, `--json`), `followup-close <id>` (30 s wait, inline when dead, `--force`), kit `listFollowups` helper | Specified |
| 6 | `open-pr-once` | 32 | `followup-api` | Decision 17: idempotent kit `openPr` (`{ id, url, created }`) and kit `listenPrComments` (`prId`, `commitSha`, `state` dedup, `branch.isClosed()`) | Specified |
| 7 | `docs` | 33 | every ticket above | Followup author guide, config reference, workflow guide alignment, worker docs, `.agents/memory`, coordinator lump example | Captured |

Follow-up top-level ticket in `backlog/todo/` (runs on `dev` after a nightly with `followup` is pinned): `remove-post-teardown-hook` (priority 34, `dependsOn: [followup]`, `manual: true`, `stages: [impl]`) switches `.lumpcode/templates/main.ts` to the `followup` + `openPr` wrapper and removes `postTeardownWorkspaceFn`, `postTeardownWorkspaceCommand` (into `REMOVED_IN_0_12`), `openPrPostTeardown`, and `PostSetupWorkspaceFnInput` / `PostTeardownWorkspaceFn`.

## Acceptance criteria

- A lump with `followup` on the worker: at the end of a dedicated run, a host process runs; killing it with SIGKILL, the supervisor starts a new one and `once` and `state` values are preserved (E2E).
- A run where any workflow throws or is aborted starts no followup; a run where every ran context returns normally (pushed, or `push: false`) does; a shared-mode run with `followup` warns and starts none; Windows warns and starts none (integration).
- A run where every context returns `push: false`: a followup starts with `branch: undefined` and every context `pushed: false`; it lives until `close()` or `followup-close <id>`, which run `onClose` with `reason: 'closed'` and clean up the same way (integration). One that closes itself on its first line leaves no record and no workspace (integration).
- A mixed run: the context not pushed plays no part in when the followup closes (test).
- Config changes on `origin/<discoveryBranch>` do not stop a running host; a relaunch when the current config has no `followup` keeps the record dormant with workspace and sessions intact, and restoring `followup` runs it again; invalid config or a throwing `followup` relaunches with backoff and preserves `once` and `state` (integration).
- `stop`, `stop --force` and `restart` leave a live followup host running; `SIGTERM` without `closeRequest` exits without closing; the next `start` resumes relaunch and closed-branch detection (integration).
- `followup-close <id>` and `close()` mark `isClosed()` true immediately; `close()` resolves before cleanup while `followup-close <id>` waits up to 30 s for a live host (and supports `--force`); cleanup runs after `followup` resolves normally or the callback returns (test).
- A review comment on a context's commit, through `listenPrComments`, makes a commit ending in `- LUMP followup: <lump> - <context>` on the branch, with the session named `impl` resumed (`resumed: true` on `claude-code`) (E2E with a fake provider).
- `lumpcode status` and the open-branch count are unchanged by followup commits (test).
- Merging the branch triggers the orchestrator tick's closed-branch sweep: runs `onClose` with `reason: 'merged'`, ends ephemeral scopes, deletes context sessions, removes the workspace, local branch, and record, and the host exits (E2E).
- A branch merged while no host runs: the next relaunch calls `followup`, fires `onClose` once, and cleans up (integration).
- A dead executor's leftovers, `claimExecutionWorktreePath`, `removeStaleExecutionWorktrees`, and `pruneLocalBranches` keep a handed-over worktree and branch while its followup record exists, and remove them on close (integration).
- Followup activity appends to `<lumpExecutionId>.log` (viewable via `lumpcode transcript <id>`) and is preserved by `retainLumpcodeLogs` while the record exists; host lifecycle events appear in `worker.log` under `followup <id>` (integration).
- The coordinator lump of `../../keep/coordinator-lump/pattern.md` can be written with these APIs (verified in tests or the `docs` ticket).
