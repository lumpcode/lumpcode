# Requirements: Followup (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `followup` · priority **32** · umbrella |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` → `lump-sessions` → **`followup`**. Followup's host, its relaunch by the supervisor and its workspace hand-over build on that re-architecture (decided 2026-12-12) |
| **Decided** | 2026-12-05/07, grilled. Amended 2026-12-18 (one followup per run, pushed or not; `close` / `onClose`; shared `git` input; sessions by `lifespan: 'context'` (renamed from `keep` by `lump-sessions`, 2026-12-20); `followup-list` / `followup-close`), discussed with the coordinator lump pattern. The first idea and its open questions: `memo-2026-11-28.md` (superseded by this file) |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump that pushes nothing and lives in its followup. Each ticket refined from this file must keep it buildable |
| **Packages** | `@lumpcode/core` (followup types), `@lumpcode/cli` (followup registry and host, supervisor, workspace and session hand-over), `cli-types` / `cli-utils` (types), `@lumpcode/recipes` (kit `openPr`, PR comment listener), this repo's template |

This file is the **canonical contract** for the tickets under `tickets/`. It builds on the `lean-api` contract (`../lean-api/requirements.md`) and on the lump-session contract of `../lump-sessions/requirements.md` (named sessions, lifespans, registry, deletion), which it does not restate.

## Problem statement and motivation

A context's work does not end at `git push`. Review comments, a failed CI, a change asked in a chat: all land after the run, on the pushed branch. Today an operator handles them by hand or starts another lump that knows nothing about the original run; the agent sessions that wrote the code are gone (and never cleaned up: every preset's `teardown` is a no-op).

`followup` is the third work function of a lump, after `contexts` and `workflow`. It starts once per run, after every workflow of the run has ended and its pushes are done, opens whatever listeners the author wants, and lives until the pushed branch is merged or deleted, or, for a run that pushed nothing, until it is closed. It isolates these side effects in their own process and survives crashes.

```ts
export default defineConfig({
  contexts,
  async workflow({ context, agent }) {
    const impl = await agent.session({ name: 'impl', lifespan: 'context' });
    await impl.prompt(`Implement ${context.name}`);
  },
  async followup({ branch, contexts, lock, git, once, close, onClose }) {
    // Nothing pushed (the same as contexts.every((c) => !c.pushed)): no followup for this run.
    if (branch === undefined) return close();
    const pr = await once(() => openPr({ branch }), 'open-pr');
    listenPrComments(pr.number, async (comment) => {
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
3. The end of a followup (its pushed branch merged or deleted, or an explicit close) runs the author's handlers, then frees every resource the followup held: kept sessions, workspace, record, process.
5. A run that pushes nothing can have a followup too: a long-lived listener that the author closes (the coordinator lump pattern).
4. Every git mutation of a followup goes through Lumpcode (git lock, no force, context suffix), so status and markers stay right.

## Non-goals

- Lumpcode polling GitHub or any other provider. Listeners are the author's code or recipe kit helpers (`listenPrComments`, `openPr`); the CLI stays unlinked to any git host.
- A queue on `prompt`, `shell` or `git`. Only `lock` serializes; outside it, concurrent events are the author's risk.
- Moving a followup to another worker. Followups, their workspaces and their sessions stay on the worker that pushed the branch.
- Windows (no process groups). A followup on Windows is not started, with a warning.
- A status store. The followup registry is a job record; git decides when a branch is closed.
- The session registry itself (names, lifespans, deletion): `lump-sessions`. This umbrella only closes followups, which ends their contexts' context sessions (`lump-sessions` decision 11), and defines the followup's own session scopes (`lump-sessions` decision 10).

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **One followup per run** (one LumpExecution), not per branch or per context. Its input carries every context of the run, each with its result and whether it was pushed. Several contexts per run stay supported. On a worker a run pushes at most one branch, so a lump that pushes still gets one followup per pushed branch. Its id is the run's id (exact format in `followup-commands`). |
| 2 | **Hosted in a detached process per followup**, spawned at the end of the run (every workflow of the run ended, the pushes done) by whoever ran it (the executor, a worker's or a `lumpcode run`'s). Started for every run of a lump that has a `followup`, pushed or not: a followup that wants nothing for a run closes itself at once (decision 18). Not a worker thread: it must outlive `run`. A crash in one followup does not touch the others. |
| 3 | **Registered on the worker** (a record under `~/.lumpcode/`: id, lump, the pushed branch if any, contexts with their JSON results and `pushed`, `once` values, host pid). **The project supervisor relaunches dead hosts** (as it keeps the worker's long-lived processes alive, `orchestration-rearch` decision 1a); any `lumpcode` command may too. Leftover processes and locks of a dead host are killed and freed like those of any dead worker process. |
| 4 | **`followup` returns `Promise<void>`**, no cleanup function. When the host dies, the OS frees in-process resources and Lumpcode kills the host's process group; external registrations (webhooks) must survive a restart anyway. `followup` may therefore be called several times for one run and must be safe to call again. |
| 5 | **`followup` is always called**, even when the relaunch finds the pushed branch already merged or deleted; Lumpcode then closes it right after. |
| 6 | **`onClose(handler)`** (was `onBranchClosed`) is registered inside `followup`, as any listener. Handlers get `{ reason: 'merged' \| 'branchDeleted' \| 'closed' }` and run in registration order, after `followup` has resolved, **at least once** (a host that dies during a handler is relaunched and fires again). Then: delete the context sessions of the run's contexts (`lump-sessions` decision 11), run the workspace teardown hook and remove the workspace, remove the record, kill the process group. |
| 7 | **When a followup closes.** With at least one pushed context, the pushed branch decides: every pushed context is `finished` (existing status logic: `reason: 'merged'`), or the branch is gone from the remote without that (`'branchDeleted'`). Contexts not pushed play no part. With no pushed context there is no branch and no status to watch: the followup lives until it is closed (decision 18, `'closed'`), which also ends a pushed followup early. `branch.closed` tells a listener not to start work; `git.commit` and `git.push` to the run's branch refuse once it is closed. |
| 8 | **`once(fn, key = 'default')`**, persisted per followup in the record. The first successful call with a key stores `fn`'s value (JSON only) and later calls, in this process or after a relaunch, return it without running `fn`. A throw stores nothing. A different callback (different source text) on a key already seen in the same process logs a warning naming the key. Same signature as the workflow `once` (in-process, per run). |
| 9 | **`lock(fn)`**: an exclusive section on the followup's workspace, reentrant (calls made inside do not wait on it; `AsyncLocalStorage`). Outside `lock`, `prompt`, `shell` and `git` run directly. |
| 10 | **`git` is the shared git input** (ticket `git-input`), the same object as the workflow's: `git.fetch(refs?)`, `git.commit({ message, context? })` and `git.push({ to?, force? })` are the only git mutations. Each call holds the git lock only while it runs (never across an agent turn); `add -A`, no empty commit (`{ committed: false }`), push without force unless `force: true`. `to` may name any branch: in `followup` it defaults to the run's pushed branch and is required when the run pushed nothing; in `workflow` it is required and refuses the run's own work branch (Lumpcode pushes it, with the markers). Reads (`git log`, `git diff`) and a local merge or rebase stay free in `shell`. Raw git mutations of refs shared with the worker (fetch, push) through `shell` are unsupported: the presets already keep remote git away from the agent, and a custom command that does not is its author's concern. |
| 11 | **A commit for a context ends its first line with `- LUMP followup: <lump> - <context>`** (`Address review 123 - LUMP followup: backlog - add-user-endpoint`). It never contains `LUMP: `, so status and the open-branch count ignore it; a test locks that. It is read anywhere in the message, like the marker, so it survives rebase and squash as the marker does. |
| 12 | **`contexts.ofCommit(sha)`** (async): the context whose `LUMP:` marker the commit carries, else the one its `LUMP followup:` suffix names, else `undefined` (a branch-level or human commit; the author decides). An unknown sha fetches the branch first, with `orchestration-rearch`'s `refreshRemoteTrackingRefs` for that branch (5e, 5f: outside the git lock). After a rebase, comments may point to shas that are gone: `undefined`. |
| 13 | **Sessions come from `lump-sessions`.** In the followup, `contexts[i].agent.session({ name })` picks up the session the workflow created with `lifespan: 'context'` for `(lump, context, name)`, or creates one (`resumed: boolean`). It works because the handed-over workspace keeps the same path (`lump-sessions` decision 5). The followup defines when its ephemeral sessions end by ending its agents' scopes (`onScopeEnd`, `lump-sessions` decision 10): to decide in `followup-api` (each listener call, or the close). |
| 14 | **Sessions live by `lifespan`, not by followup.** A followup no longer keeps sessions on its own: a workflow that wants its followup to pick up a session creates it with `lifespan: 'context'` (ephemeral sessions are deleted when each workflow ends). Context sessions end when their context is seen `finished`, when idle past `maxIdleDays`, or when the followup bound to it closes (decision 6). |
| 15 | **The workspace is handed over.** With a `followup`, the run does not remove its workspace, pushed or not: the host takes it, already prepared. It lives until the followup closes. A host that finds it missing (reboot, crash) recreates it at the same path; preparing it again is the author's code, written so it checks what is already done. Without a `followup`, the workspace is removed at the end of the run, as today. |
| 16 | **The workspace teardown hook runs once per workspace, right before its removal**: at the end of the run without a `followup`, at followup close with one. It no longer runs between push and followup. |
| 17 | **Opening a PR**: with a `followup`, in the followup through `once` and an idempotent kit `openPr` (checks for an open PR first); without one, in the teardown hook as today (`openPrPostTeardown`). The template picks one by whether the lump has a `followup`. |
| 18 | **Closing a followup.** Inside, `close()` closes it now with `reason: 'closed'` (handlers and cleanup as decision 6); nothing relaunches it. A lump that wants no followup for a run with nothing pushed writes `if (contexts.every((c) => !c.pushed)) return close();` as its first line. Outside, `lumpcode followup-list` lists the followups alive on the worker (id, lump, contexts, pushed branch if any, host alive or not) and `lumpcode followup-close <id>` closes one the same way. A recipe kit helper reads the same list (`followup-list --json`), so a lump's `contexts` can skip a context that already has a followup without the recipes package reading the registry's files. |

## Interfaces

```ts
export interface FollowupInput<CV, LV, RV> {
  /** The pushed branch; undefined when the run pushed nothing. */
  branch: { name: string; baseBranch: string; closed: boolean } | undefined;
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
  /** Closes the followup now (decision 18). */
  close(): Promise<void>;
  onClose(handler: (input: { reason: 'merged' | 'branchDeleted' | 'closed' }) => Promise<void> | void): void;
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

// Session names and `resumed`: ../lump-sessions/requirements.md
```

### Lifecycle

| Moment | What happens |
| --- | --- |
| End of the run (workflows ended, pushes done), lump has `followup` | Record written, host spawned (detached, own process group), workspace handed over, pushed or not. The run ends. |
| Host start | Load the lump config (current code, not the code of the run), call `followup`, then check the pushed branch if any. |
| Event | The author's listener; `lock`, `agent`, `shell`, `git` as above. |
| Host dies | Supervisor (or another `lumpcode` command) sees the dead pid, frees its leftovers, spawns a new host: `followup` is called again with the same record. |
| Pushed branch merged or deleted, `close()`, or `followup-close <id>` | Handlers (decision 6), kept sessions deleted, teardown hook, workspace removed, record removed, process group killed. |

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `git-input` | 29 | — | Decision 10: the shared `git` (`fetch`, `commit`, `push({ to, force })`) in `WorkflowInput`, and the same object for `followup` |
| `workspace-handover` | 29 | — (umbrella depends on `lump-sessions`) | Decisions 15–16: workspace kept at run end when the lump has `followup`, pushed or not, recreation at the same path, the teardown hook moved to just before removal |
| `followup-host` | 30 | `workspace-handover` | Decisions 2–5 and 7: the record, the detached host, relaunch by the supervisor, closed detection, leftover cleanup, Windows skip |
| `followup-api` | 31 | `followup-host`, `git-input` | Decisions 1, 6, 8–14 and the `FollowupInput` interface (`pushed`, `close`, `onClose`), `followup` in `LumpJsConfig` and `lump-plan` |
| `followup-commands` | 32 | `followup-api` | Decision 18: `followup-list` (and `--json`), `followup-close <id>`, the kit helper that reads the list |
| `open-pr-once` | 32 | `followup-api` | Decision 17: idempotent kit `openPr`, a kit PR comment listener, this repo's template |
| `docs` | 33 | every ticket above | A "Follow up on a branch" guide, the config reference, the worker docs (what runs where, worker-local), memory |

## Acceptance criteria

- A lump with `followup` on the worker: at the end of the run, a host process runs; killing it with SIGKILL, the supervisor starts a new one and `once` values are not recomputed (E2E).
- A review comment on a context's commit, through the kit listener, makes a commit ending in `- LUMP followup: <lump> - <context>` on the branch, with the session named `impl` resumed (`resumed: true` on `claude-code`) (E2E with a fake provider).
- `lumpcode status` and the open-branch count are unchanged by followup commits (test).
- Merging the branch runs `onClose` with `reason: 'merged'`, deletes the kept sessions, removes the workspace and the record, and the host exits (E2E).
- A run where every context returns `push: false`: a followup starts with `branch: undefined` and every context `pushed: false`; it lives until `close()` or `followup-close <id>`, which run `onClose` with `reason: 'closed'` and clean up the same way (integration). One that closes itself on its first line leaves no record and no workspace (integration).
- A mixed run: the context not pushed plays no part in when the followup closes (test).
- A branch merged while no host runs: the next relaunch calls `followup`, fires the close handlers once, and cleans up (integration).
- A lump without `followup` keeps today's behavior: workspace removed at run end, teardown hook and `openPrPostTeardown` as before, its sessions not kept deleted when each workflow ends.
- The coordinator lump of `../../keep/coordinator-lump/pattern.md` can be written with these APIs (an example lump in a test fixture or the docs ticket).

## Open questions

1. **Checkout strategy.** Settled by `orchestration-rearch`: on a worker every LumpExecution has its own execution worktree (the main worktree is a discovery slot), so the hand-over is always a worktree. Left for a shared-mode `run` only, which still uses the current checkout.
2. **Closed-detection cost.** One host per branch polling the remote makes N `ls-remote` calls and N ref refreshes (fetches run outside the git lock, each transaction takes it briefly). Proposed: the supervisor checks all registered branches in one pass and signals the hosts. Interval to decide in `followup-host`.
3. **Lumps that do not push**: decided 2026-12-18, a followup starts for every run, pushed or not (decisions 2, 7, 18). Left for `followup-api`: shared mode, where `push` is ignored and the review prompt decides for the batch.
4. **Hook name.** Keep `postTeardownWorkspaceFn` / `Command` or rename to `teardownWorkspace` now that it runs once, right before removal. Decide in `workspace-handover`.
5. **Where followup activity shows**: transcript per branch, dashboard, `lumpcode status`. Decide in `followup-api`.
6. **Host survival on a systemd worker.** A detached child stays in the service cgroup and dies when the service stops, unless `KillMode=process` keeps it (the systemd follow-up of `orchestration-rearch`; no unit in that umbrella). Whether to spawn it with `systemd-run --user` instead: measure on the worker in `followup-host`.
