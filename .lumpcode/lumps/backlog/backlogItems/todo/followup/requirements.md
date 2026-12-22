# Requirements: Followup (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `followup` · priority **32** · umbrella |
| **Status** | Specified, pending implementation |
| **Depends on** | — (builds on the completed `orchestration-rearch`, `lean-api` and `lump-sessions` contracts) |
| **Packages** | `@lumpcode/core` (followup types), `@lumpcode/cli` (followup registry and host, supervisor, workspace and session hand-over), `cli-types` / `cli-utils` (types), `@lumpcode/recipes` (kit `openPr`, PR comment listener), this repo's template |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump that pushes nothing and lives in its followup. Each ticket refined from this file must keep it buildable |
| **Decided** | 2026-12-05/07, grilled. Amended 2026-12-18 (one followup per run, pushed or not; `close` / `onClose`; shared `git` input; sessions by `lifespan: 'context'`; `followup-list` / `followup-close`) and 2026-12-22 (shared mode excluded; non-failed runs only; worker-local record and ownership; per-followup `state`; `branch.isClosed()`; config loaded from the discovery branch; config changes do not stop running hosts; stop/restart keep hosts). The first idea and its open questions: `memo-2026-11-28.md` (superseded by this file) |

This file is the **canonical contract** for the tickets under `tickets/`. It builds on the completed `lean-api` contract (normalized workflow results, workflow `once`, per-context `push`) and the `lump-sessions` contract (named sessions, `lifespan: 'context'`, the session registry and its deletion), and on the `orchestration-rearch` worker (supervisor, execution worktrees, `LumpExecution`). It does not restate them.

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
  async followup({ branch, contexts, lock, git, once, close, onClose }) {
    // Nothing pushed: the author decides whether this run needs a listener.
    if (branch === undefined) return close();
    const pr = await once(() => openPr({ branch }), 'open-pr');
    listenPrComments(pr.number, async (comment) => {
      if (await branch.isClosed()) return;
      await lock(async () => {
        const target = await contexts.ofCommit(comment.commitSha);
        if (target === undefined) return;
        const impl = await target.agent.session({ name: 'impl' });
        await impl.prompt(`Address: ${comment.body}`);
        await git.commit({ message: `Address review ${comment.id}`, context: target });
        await git.push();
      });
    });
    onClose(async ({ reason }) => {
      await postToChat(`${branch.name}: ${reason}`);
    });
  },
});
```

## Goals

1. A lump reacts to events on its pushed branch (review comments, chat requests, anything with a listener) with the same agent sessions that wrote the code.
2. A followup survives a crash or a restart of its process: it is registered on the worker and relaunched.
3. The end of a followup (its pushed branch merged or deleted, or an explicit close) runs the author's handlers, then frees every resource the followup held: context sessions, workspace, record, process.
4. A run that pushes nothing can have a followup too: a long-lived listener that the author closes (the coordinator lump pattern).
5. Every git mutation of a followup goes through Lumpcode (git lock, no force, context suffix), so status and markers stay right.

## Non-goals

- Lumpcode polling GitHub or any other provider. Listeners are the author's code or recipe kit helpers (`listenPrComments`, `openPr`); the CLI stays unlinked to any git host.
- A queue on `prompt`, `shell` or `git`. Only `lock` serializes; outside it, concurrent events are the author's risk.
- Moving a followup to another worker. Followups, their workspaces and their sessions stay on the worker that ran them.
- Windows (no process groups). A followup on Windows is not started, with a warning.
- A status store. The followup registry is a job record; git decides when a branch is closed.
- Shared mode. Shared `lumpcode run` never starts a followup (it logs a warning).
- A config watcher for a running host. Config changes do not stop an existing followup; a host reloads config when it starts or is relaunched.
- A shared or global author state store. `state` is per followup; cross-followup or cross-lump state stays author-owned.
- The session registry itself (names, lifespans, deletion). This umbrella only closes followups, which ends their contexts' context sessions; followup session scopes are left to `followup-api` (decision 13).

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **One followup per run** (one `LumpExecution`), dedicated runs only, not per branch or per context. Its input carries every context of the run that ran, each with its normalized workflow result, whether it was pushed, and an agent. Several contexts per run stay supported. On a worker a run pushes at most one branch. Its id is the run's id (the `LumpExecution` id). |
| 2 | **Hosted in a detached process per followup**, spawned at the end of a dedicated run whose lump has a `followup`, when at least one context ran and no workflow threw or aborted (every ran context ended `pushed` or `notPushed`), after pushes are done, pushed or not. Not spawned for no contexts/`nothingToDo`, pre-workflow failures (planning, config load, worktree, refresh, setup), or cancelled/aborted runs; shared mode never starts one (decision 20). A followup that wants nothing for a run closes itself at once (decision 18). Not a worker thread: it must outlive `run`. A crash in one followup does not touch the others. |
| 3 | **Registered on the worker** as one JSON record per followup: `~/.lumpcode/workers/<project>/followups/<id>.json`. The record holds `id`, `lumpName`, `discoveryBranch`, `baseBranch`, `workBranch` (always, even when nothing was pushed), `pushed` boolean, `workspacePath`, `lumpVariables`, `contexts` (full context including variables, normalized result, `pushed`), persisted `once` values and `state`, host owner `{ pid, startId }`, and the host's live tracked calls (`{ pgid, startId }` or `{ scope }`). **The project supervisor relaunches dead hosts**; any `lumpcode` command may too. Leftover calls/scopes and locks of a dead host are killed and freed like those of any dead worker process. A handed-over worktree is kept while its followup record exists (decision 15). |
| 4 | **`followup` returns `Promise<void>`**, no cleanup function. When the host dies, the OS frees in-process resources and Lumpcode kills the host's process group and tracked calls/scopes; external registrations (webhooks) must survive a restart anyway. `followup` may therefore be called several times for one run and must be safe to call again. |
| 5 | **`followup` is always called** when the current config has one, even when the relaunch finds the pushed branch already merged or deleted; Lumpcode then closes it right after. A config without `followup` is handled by decision 21. |
| 6 | **`onClose(handler)`** is registered inside `followup`, as any listener. Handlers get `{ reason: 'merged' \| 'branchDeleted' \| 'closed' }` and run in registration order, after `followup` has resolved normally, **at least once** (a host that dies during a handler is relaunched and fires again). A rejected `followup` is a host failure (decision 21), not a close. Then: delete the context sessions of the run's contexts, run the workspace teardown hook and remove the workspace and local branch, kill tracked calls/scopes (and the host process group when cleanup is driven from outside), remove the record **last**, and the host exits. A crash at any step is retried because the record remains until the end. |
| 7 | **When a followup closes.** With at least one pushed context, the pushed branch decides: every pushed context is `finished` (existing status logic; the close reason is `'merged'`), or the branch is gone from the remote without that (`'branchDeleted'`). Contexts not pushed play no part. With no pushed context there is no branch and no status to watch: the followup lives until it is closed (decision 18, `'closed'`), which also ends a pushed followup early. `branch.isClosed()` is an async live check, true once closure is requested or detected; `git.commit` and `git.push` to the run's pushed branch refuse once closed. Closure conditions are checked in one pass for all records; the interval is decided in `followup-host`. |
| 8 | **`once(fn, key = 'default')`**, persisted per followup in the record. The first successful call with a key stores `fn`'s value (JSON only) and later calls, in this process or after a relaunch, return it without running `fn`. A throw stores nothing. A different callback (different source text) on a key already seen in the same process logs a warning naming the key. Same signature as the workflow `once` (in-process, per run). |
| 9 | **`lock(fn)`**: an exclusive section on the followup's workspace, reentrant (calls made inside do not wait on it; `AsyncLocalStorage`). Outside `lock`, `prompt`, `shell` and `git` run directly. |
| 10 | **`git` is the shared git input** (ticket `git-input`), the same object as the workflow's: `git.fetch(refs?)`, `git.commit({ message, context? })` and `git.push({ to?, force? })` are the only git mutations. `git.fetch` follows the no-network-under-lock rule: fetch into private mirror refs outside the git lock, then update tracking refs under it (`refreshRemoteTrackingRefs`). `commit` and `push` hold the git lock only while they run, never across an agent turn. `add -A`, no empty commit (`{ committed: false }`), push without force unless `force: true`. `to` may name any branch: in `followup` it defaults to the run's pushed branch and is required when the run pushed nothing; in `workflow` it is required and refuses the run's own work branch (Lumpcode pushes it, with the markers). Reads (`git log`, `git diff`) and a local merge or rebase stay free in `shell`. Raw git mutations of refs shared with the worker (fetch, push) through `shell` are unsupported: the presets already keep remote git away from the agent, and a custom command that does not is its author's concern. |
| 11 | **A commit for a context ends its first line with `- LUMP followup: <lump> - <context>`** (`Address review 123 - LUMP followup: backlog - add-user-endpoint`). It never contains `LUMP: `, so status and the open-branch count ignore it; a test locks that. It is read anywhere in the message, like the marker, so it survives rebase and squash as the marker does. |
| 12 | **`contexts.ofCommit(sha)`** (async): the context whose `LUMP:` marker the commit carries, else the one its `LUMP followup:` suffix names, else `undefined` (a branch-level or human commit; the author decides). An unknown sha fetches the branch first, with `refreshRemoteTrackingRefs` for that branch (outside the git lock). After a rebase, comments may point to shas that are gone: `undefined`. |
| 13 | **Sessions come from `lump-sessions`.** In the followup, `contexts[i].agent.session({ name })` picks up the session the workflow created with `lifespan: 'context'` for `(lump, context, name)`, or creates one (`resumed: boolean`). It works because the handed-over workspace keeps the same path. The followup defines when its ephemeral sessions end by ending its agents' scopes (`onScopeEnd`): to decide in `followup-api` (each listener call, or the close). |
| 14 | **Sessions live by `lifespan`, not by followup.** A followup no longer keeps sessions on its own: a workflow that wants its followup to pick up a session creates it with `lifespan: 'context'` (ephemeral sessions are deleted when each workflow ends). Context sessions end when their context is seen `finished`, when idle past `maxIdleDays`, or when the followup bound to it closes (decision 6). |
| 15 | **The workspace is handed over.** With a `followup`, a dedicated run does not remove its execution worktree, pushed or not: the host takes it, already prepared, and it lives until the followup closes. The hand-over is always an execution worktree (shared mode never has a followup, decision 20). A host that finds it missing (reboot, crash) recreates it at the same path; preparing it again is the author's code, written so it checks what is already done. The worktree stays locked and owned while the record exists: `cleanupWorkerLeftovers`, `killExecutionLeftovers` and `removeStaleExecutionWorktrees` never remove a handed-over worktree. Without a `followup`, the worktree is removed at the end of the run, as today. |
| 16 | **The workspace teardown hook runs once per workspace, right before its removal**: at the end of the run without a `followup`, at followup close with one. It no longer runs between push and followup. |
| 17 | **Opening a PR**: with a `followup`, in the followup through `once` and an idempotent kit `openPr` (checks for an open PR first); without one, in the teardown hook as today (`openPrPostTeardown`). The template picks one by whether the lump has a `followup`. |
| 18 | **Closing a followup.** Inside, `close()` marks the followup closed immediately and resolves immediately; it does not wait for cleanup. Closure work (decision 6) starts after `followup` resolves normally, or after the current listener callback returns; `return close()` is safe. A lump that wants no followup for a run with nothing pushed writes `if (branch === undefined) return close();` as its first line. Outside, `lumpcode followup-list` lists the registered followups on the worker (id, lump, contexts, pushed branch if any, host alive or not) and `lumpcode followup-close <id>` closes one the same way: a live host runs its loaded handlers then cleanup; with no live host, current config loads for handlers when available, otherwise cleanup runs without handlers (including a dormant record whose config has no `followup`). A recipe kit helper reads the same list (`followup-list --json`), so a lump's `contexts` can skip a context that already has a followup without the recipes package reading the registry's files. |
| 19 | **Per-followup state.** `state.get(key)`, `state.set(key, value)` and `state.delete(key)` read and mutate a JSON key-value map stored in the followup record (together with `once` values, but separate from them). Calls are async; writes are serialized and atomic with the record; values are JSON only. It survives host crashes and relaunches, and is cleared when the followup closes. Cross-followup or cross-lump state (the coordinator registry) stays author-owned at a project path. |
| 20 | **Shared mode never starts a followup.** Shared `lumpcode run` runs in the user's checkout with no worktree, no push and no run id; when the lump config has a `followup`, it logs one warning and continues without one. Dedicated `lumpcode run` and worker runs behave as this contract specifies. |
| 21 | **Host config and failure.** Host start and every relaunch load the current lump config from `origin/<discoveryBranch>` (a short-lived prepared tree, not the handed-over worktree), then call `followup`. A running host keeps the code it loaded: a config change on the discovery branch does not stop it. If a relaunch finds no `followup` in the current config, the host does not run and leaves the record, workspace, sessions, `once` and `state` in place (log a warning); if the field returns later, it can run again. Removing `followup` is not a stop mechanism. An invalid config or a throwing/rejecting `followup` is a host failure: log it, keep the record/workspace, and relaunch with capped backoff (5 s → 5 min, reset after healthy uptime), preserving `once` and `state`. `disabled: true` does not stop existing followups; it only gates new runs. `stop`, `stop --force` and `restart` leave followups and detached hosts running; while the worker is stopped no relaunch or closed-branch sweep happens, and the next `start` resumes management. |

## Interfaces

```ts
export interface FollowupInput<CV, LV, RV> {
  /** The pushed branch; undefined when the run pushed nothing. */
  branch: FollowupBranch | undefined;
  contexts: FollowupContexts<CV, RV>;
  lumpVariables: LV;
  projectRoot: string;
  /** The run's workspace, handed over; recreated at the same path if missing. */
  workspacePath: string;
  shell: Shell;
  log: (message: string) => void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  /** Shared with WorkflowInput (ticket git-input); `to` defaults to the pushed branch here. */
  git: Git<FollowupContext<CV, RV>>;
  once<T extends Json>(fn: () => Promise<T>, key?: string): Promise<T>;
  state: FollowupState;
  /** Marks the followup closed now; resolves immediately (decision 18). */
  close(): Promise<void>;
  onClose(handler: (input: { reason: FollowupCloseReason }) => Promise<void> | void): void;
}

export type FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed';

export interface FollowupBranch {
  readonly name: string;
  readonly baseBranch: string;
  /** Live check: true once closure is requested or detected (decision 7). */
  isClosed(): Promise<boolean>;
}

export interface FollowupState {
  get<T extends Json = Json>(key: string): Promise<T | undefined>;
  set(key: string, value: Json): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Git<C> {
  fetch(refs?: string[]): Promise<void>;
  commit(input: { message: string; context?: C }): Promise<{ committed: boolean }>;
  push(input?: { to?: string; force?: boolean }): Promise<void>;
}

export interface FollowupContext<CV, RV> {
  context: Context<CV>;
  /** The workflow's normalized result, JSON (lean-api). */
  result: ContextResult<RV>['result'];
  /** false: the workflow returned push: false (no marker on the branch). */
  pushed: boolean;
  /** Bound to this context; sessions by name (decision 13). */
  agent: Agent;
}

export interface FollowupContexts<CV, RV> extends ReadonlyArray<FollowupContext<CV, RV>> {
  ofCommit(sha: string): Promise<FollowupContext<CV, RV> | undefined>;
}

export type FollowupFn<CV, LV, RV> = (input: FollowupInput<CV, LV, RV>) => Promise<void>;
```

### Host lifecycle

**Identity (stable for the whole followup)**

- `id` is the run's `LumpExecution` id (`le-…`), unchanged across every relaunch.
- Record: `~/.lumpcode/workers/<project>/followups/<id>.json`.
- Host process: detached, its own process group; each launch stores owner `{ pid, startId }` in the record. Liveness always checks `pid` + `startId`, so a reused pid is never mistaken for the host.
- Workspace stays at `.lumpcode/worktrees/<workBranch>/`; context sessions resume by `(lump, context, name)` in that same path.
- `followup-list` and `followup-close <id>` use the same `id`.

**What spawns one**

- The executor, at the end of a dedicated run that satisfies decision 2, after the push phase. Not for no-context runs, pre-workflow failures, or cancelled/aborted runs.
- It writes the record, spawns the detached host, and hands over the worktree (no removal, teardown hook deferred) before the executor exits.
- Host start and relaunch load the current lump config from `origin/<discoveryBranch>` (decision 21), then call `followup`; nothing pushed → `branch: undefined`.

**What relaunches one**

- The project supervisor (when the worker runs; any `lumpcode` command may also) relaunches a dead host or a record whose host is not alive, per decisions 3 and 21.
- Config changes do not restart or stop a running host. A relaunch that finds no `followup` in the current config leaves the record dormant until the field returns.
- `stop`, `stop --force` and `restart` leave hosts running; while the worker is stopped no relaunch or closed-branch sweep happens; the next `start` resumes it.
- A crash at any cleanup step is retried because the record is removed last.

**What ends one**

- **Automatic, pushed branch only:** every pushed context is `finished` → `merged`, or the branch is gone from `origin` → `branchDeleted` (decision 7; interval decided in `followup-host`). A followup with nothing pushed only ends explicitly.
- **Explicit, any followup:** `close()` inside, or `followup-close <id>`. Removing `followup` from config is not a stop.
- **Close sequence:** mark closed (`isClosed()` true, git refuses) → wait until `followup` resolves normally / current callback returns → `onClose` handlers in registration order → delete the run contexts' context sessions → run the teardown hook → remove worktree and local branch → kill tracked calls/scopes (and the host process group if cleanup is external) → remove record last → host exits.
- **Host crash/kill:** the OS kills the host; cleanup kills leftover calls/scopes and relaunches (the worktree stays while the record exists). `followup` runs again; `once` and `state` survive; handlers are at-least-once.

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `git-input` | 29 | — | Decision 10: the shared `git` (`fetch`, `commit`, `push({ to, force })`) in `WorkflowInput`, and the same object for `followup` |
| `workspace-handover` | 29 | — | Decisions 15–16: workspace and ownership kept at run end when the lump has `followup`, pushed or not, recreation at the same path, cleanup preserves handed-over worktrees, the teardown hook moved to just before removal |
| `followup-host` | 30 | `workspace-handover` | Decisions 2–5, 7 and 21: the record and identity, the detached host, config loading, relaunch by the supervisor, closed detection, cleanup and ownership, Windows skip |
| `followup-api` | 31 | `followup-host`, `git-input` | Decisions 1, 6, 8–14, 18 and 19: the `FollowupInput` interface (`branch.isClosed`, `pushed`, `state`, `close`, `onClose`), `followup` in `LumpJsConfig` and `lump-plan` |
| `followup-commands` | 32 | `followup-api` | Decision 18: `followup-list` (and `--json`), `followup-close <id>`, the kit helper that reads the list |
| `open-pr-once` | 32 | `followup-api` | Decision 17: idempotent kit `openPr`, a kit PR comment listener, this repo's template |
| `docs` | 33 | every ticket above | A "Follow up on a run" guide, the config reference, the worker docs, memory |

## Acceptance criteria

- A lump with `followup` on the worker: at the end of a dedicated run, a host process runs; killing it with SIGKILL, the supervisor starts a new one and `once` and `state` values are preserved (E2E).
- A run where any workflow throws or is aborted starts no followup; a run where every ran context returns normally (pushed, or `push: false`) does; a shared-mode run with `followup` warns and starts none (integration).
- A run where every context returns `push: false`: a followup starts with `branch: undefined` and every context `pushed: false`; it lives until `close()` or `followup-close <id>`, which run `onClose` with `reason: 'closed'` and clean up the same way (integration). One that closes itself on its first line leaves no record and no workspace (integration).
- A mixed run: the context not pushed plays no part in when the followup closes (test).
- Config changes on the discovery branch do not stop a running host; a relaunch when the current config has no `followup` keeps the record, workspace and sessions dormant, and restoring `followup` runs it again; invalid config or a throwing `followup` relaunches with backoff and preserves `once`/`state` (integration).
- `stop`, `stop --force` and `restart` leave a live followup host running; the next `start` resumes relaunch and closed-branch detection (integration).
- `followup-close <id>` and `close()` mark `isClosed()` true immediately and resolve before cleanup; cleanup runs after `followup` resolves normally / the callback returns (test).
- A review comment on a context's commit, through the kit listener, makes a commit ending in `- LUMP followup: <lump> - <context>` on the branch, with the session named `impl` resumed (`resumed: true` on `claude-code`) (E2E with a fake provider).
- `lumpcode status` and the open-branch count are unchanged by followup commits (test).
- Merging the branch runs `onClose` with `reason: 'merged'`, deletes the context sessions, removes the workspace and the record, and the host exits (E2E).
- A branch merged while no host runs: the next relaunch calls `followup`, fires the close handlers once, and cleans up (integration).
- A dead executor's leftovers and the supervisor cleanup keep a handed-over worktree while its followup record exists, and remove it on close (integration).
- A lump without `followup` keeps today's behavior: worktree removed at run end, teardown hook and `openPrPostTeardown` as before, ephemeral sessions end with each workflow.
- The coordinator lump of `../../keep/coordinator-lump/pattern.md` can be written with these APIs (an example lump in a test fixture or the docs ticket).
