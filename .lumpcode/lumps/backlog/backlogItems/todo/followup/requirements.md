# Requirements: Followup (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `followup` · priority **32** · umbrella |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` → `lump-sessions` → **`followup`**. Followup's host, its relaunch by the supervisor and its workspace hand-over build on that re-architecture (decided 2026-12-12) |
| **Decided** | 2026-12-05/07, grilled. The first idea and its open questions: `memo-2026-11-28.md` (superseded by this file) |
| **Packages** | `@lumpcode/core` (followup types), `@lumpcode/cli` (followup registry and host, supervisor, workspace and session hand-over), `cli-types` / `cli-utils` (types), `@lumpcode/recipes` (kit `openPr`, PR comment listener), this repo's template |

This file is the **canonical contract** for the tickets under `tickets/`. It builds on the `lean-api` contract (`../lean-api/requirements.md`) and on the lump-session contract of `../lump-sessions/requirements.md` (named sessions, registry, resume, deletion), which it does not restate.

## Problem statement and motivation

A context's work does not end at `git push`. Review comments, a failed CI, a change asked in a chat: all land after the run, on the pushed branch. Today an operator handles them by hand or starts another lump that knows nothing about the original run; the agent sessions that wrote the code are gone (and never cleaned up: every preset's `teardown` is a no-op).

`followup` is the third work function of a lump, after `contexts` and `workflow`. It starts once the branch is pushed, opens whatever listeners the author wants, and lives until the branch is merged or deleted. It isolates these side effects in their own process and survives crashes.

```ts
export default defineConfig({
  contexts,
  async workflow({ context, agent }) {
    const impl = await agent.session({ name: 'impl' });
    await impl.prompt(`Implement ${context.name}`);
  },
  async followup({ branch, contexts, lock, git, once, onBranchClosed }) {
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
    onBranchClosed(async ({ merged }) => {
      await postToChat(`${branch.name} ${merged ? 'merged' : 'closed'}`);
    });
  },
});
```

## Goals

1. A lump reacts to events on its pushed branch (review comments, chat requests, anything with a listener) with the same agent sessions that wrote the code.
2. A followup survives a crash or a restart of its process: it is registered on the worker and relaunched.
3. The end of a branch (merged or deleted) runs the author's handlers once the branch is closed, then frees every resource the branch held: sessions, workspace, record, process.
4. Every git mutation of a followup goes through Lumpcode (git lock, no force, context suffix), so status and markers stay right.

## Non-goals

- Lumpcode polling GitHub or any other provider. Listeners are the author's code or recipe kit helpers (`listenPrComments`, `openPr`); the CLI stays unlinked to any git host.
- A queue on `prompt`, `shell` or `git`. Only `lock` serializes; outside it, concurrent events are the author's risk.
- Moving a followup to another worker. Followups, their workspaces and their sessions stay on the worker that pushed the branch.
- Windows (no process groups). A followup on Windows is not started, with a warning.
- A status store. The followup registry is a job record; git decides when a branch is closed.
- The session registry itself (names, resume, deletion): `lump-sessions`. This umbrella only decides how long a followup keeps sessions.

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **One followup per branch** (per run of a lump that pushed), not per context. Its input carries every context of the branch. Several contexts per branch stay supported. |
| 2 | **Hosted in a detached process per branch**, spawned right after the push by whoever pushed (the executor, a worker's or a `lumpcode run`'s). Not a worker thread: it must outlive `run`. A crash in one followup does not touch the others. |
| 3 | **Registered on the worker** (a record under `~/.lumpcode/`: lump, branch, contexts and their JSON results, `once` values, host pid). **The project supervisor relaunches dead hosts** (as it keeps the worker's long-lived processes alive, `orchestration-rearch` decision 1a); any `lumpcode` command may too. Leftover processes and locks of a dead host are killed and freed like those of any dead worker process. |
| 4 | **`followup` returns `Promise<void>`**, no cleanup function. When the host dies, the OS frees in-process resources and Lumpcode kills the host's process group; external registrations (webhooks) must survive a restart anyway. `followup` may therefore be called several times for one branch and must be safe to call again. |
| 5 | **`followup` is always called**, even when the relaunch finds the branch already closed; Lumpcode then fires the close event right after. |
| 6 | **`onBranchClosed(handler)`** is registered inside `followup`, as any listener. Handlers get `{ merged }` and run in registration order, after `followup` has resolved, **at least once** (a host that dies during a handler is relaunched and fires again). Then: delete the branch's sessions, run the workspace teardown hook and remove the workspace, remove the record, kill the process group. |
| 7 | **Closed** means every context of the branch is `finished` (existing status logic: `merged: true`), or the branch is gone from the remote without that (`merged: false`). `branch.closed` tells a listener not to start work; `git.commit` and `git.push` refuse once the branch is closed. |
| 8 | **`once(fn, key = 'default')`**, persisted per branch in the record. The first successful call with a key stores `fn`'s value (JSON only) and later calls, in this process or after a relaunch, return it without running `fn`. A throw stores nothing. A different callback (different source text) on a key already seen in the same process logs a warning naming the key. Same signature as the workflow `once` (in-process, per run). |
| 9 | **`lock(fn)`**: an exclusive section on the branch workspace, reentrant (calls made inside do not wait on it; `AsyncLocalStorage`). Outside `lock`, `prompt`, `shell` and `git` run directly. |
| 10 | **`git.commit({ message, context? })` and `git.push()`** are the only git mutations: under the git lock, `add -A`, no empty commit (`{ committed: false }`), push without force. Reads (`git log`, `git diff`) stay free in `shell`. Raw git mutations through `shell` are unsupported. |
| 11 | **A commit for a context ends its first line with `- LUMP followup: <lump> - <context>`** (`Address review 123 - LUMP followup: backlog - add-user-endpoint`). It never contains `LUMP: `, so status and the open-branch count ignore it; a test locks that. It is read anywhere in the message, like the marker, so it survives rebase and squash as the marker does. |
| 12 | **`contexts.ofCommit(sha)`** (async): the context whose `LUMP:` marker the commit carries, else the one its `LUMP followup:` suffix names, else `undefined` (a branch-level or human commit; the author decides). An unknown sha fetches the branch first, with `orchestration-rearch`'s `refreshRemoteTrackingRefs` for that branch (5e, 5f: outside the git lock). After a rebase, comments may point to shas that are gone: `undefined`. |
| 13 | **Sessions come from `lump-sessions`.** In the followup, `contexts[i].agent.session({ name })` resumes the session the workflow recorded for `(lump, context, name)` or creates one (`resumed: boolean`). Resume works because the handed-over workspace keeps the same path (registry decision 7). |
| 14 | **A followup keeps its branch's sessions.** When the lump has a `followup` and the branch was pushed, the sessions are not deleted at the end of each workflow (the registry's default) but when the branch closes (decision 6). When the branch is not pushed, the registry's default applies. |
| 15 | **The workspace is handed over.** With a `followup`, the run does not remove the branch workspace: the host takes it, already prepared. It lives until the branch closes. A host that finds it missing (reboot, crash) recreates it at the same path; preparing it again is the author's code, written so it checks what is already done. Without a `followup`, the workspace is removed at the end of the run, as today. |
| 16 | **The workspace teardown hook runs once per workspace, right before its removal**: at the end of the run without a `followup`, at branch close with one. It no longer runs between push and followup. |
| 17 | **Opening a PR**: with a `followup`, in the followup through `once` and an idempotent kit `openPr` (checks for an open PR first); without one, in the teardown hook as today (`openPrPostTeardown`). The template picks one by whether the lump has a `followup`. |

## Interfaces

```ts
export interface FollowupInput<CV, LV, RV> {
  branch: { name: string; baseBranch: string; closed: boolean };
  contexts: FollowupContexts<CV, RV>;
  lumpVariables: LV;
  projectRoot: string;
  /** The branch workspace, created on first use if missing. */
  workspacePath: string;
  shell: Shell;
  log: (message: string) => void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  git: {
    commit(input: { message: string; context?: FollowupContext<CV, RV> }): Promise<{ committed: boolean }>;
    push(): Promise<void>;
  };
  once<T extends Json>(fn: () => Promise<T>, key?: string): Promise<T>;
  onBranchClosed(handler: (input: { merged: boolean }) => Promise<void> | void): void;
}

export interface FollowupContext<CV, RV> {
  context: Context<CV>;
  /** The workflow's normalized result, JSON (lean-api). */
  result: ContextResult<RV>['result'];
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
| End of the run, branch pushed, lump has `followup` | Record written, host spawned (detached, own process group), workspace handed over. The run ends. |
| Host start | Load the lump config (current code, not the code of the run), call `followup`, then check the branch. |
| Event | The author's listener; `lock`, `agent`, `shell`, `git` as above. |
| Host dies | Supervisor (or another `lumpcode` command) sees the dead pid, frees its leftovers, spawns a new host: `followup` is called again with the same record. |
| Branch closed | Handlers (decision 6), sessions deleted, teardown hook, workspace removed, record removed, process group killed. |

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `workspace-handover` | 29 | — (umbrella depends on `lump-sessions`) | Decisions 14–16: workspace and sessions kept at run end when the lump has `followup`, recreation at the same path, the teardown hook moved to just before removal |
| `followup-host` | 30 | `workspace-handover` | Decisions 2–5 and 7: the record, the detached host, relaunch by the supervisor, closed detection, leftover cleanup, Windows skip |
| `followup-api` | 31 | `followup-host` | Decisions 1, 6, 8–13 and the `FollowupInput` interface, `followup` in `LumpJsConfig` and `lump-plan` |
| `open-pr-once` | 32 | `followup-api` | Decision 17: idempotent kit `openPr`, a kit PR comment listener, this repo's template |
| `docs` | 33 | every ticket above | A "Follow up on a branch" guide, the config reference, the worker docs (what runs where, worker-local), memory |

## Acceptance criteria

- A lump with `followup` on the worker: after the push, a host process runs; killing it with SIGKILL, the supervisor starts a new one and `once` values are not recomputed (E2E).
- A review comment on a context's commit, through the kit listener, makes a commit ending in `- LUMP followup: <lump> - <context>` on the branch, with the session named `impl` resumed (`resumed: true` on `claude-code`) (E2E with a fake provider).
- `lumpcode status` and the open-branch count are unchanged by followup commits (test).
- Merging the branch runs `onBranchClosed` with `merged: true`, deletes the branch's sessions, removes the workspace and the record, and the host exits (E2E).
- A branch merged while no host runs: the next relaunch calls `followup`, fires the close handlers once, and cleans up (integration).
- A lump without `followup` keeps today's behavior: workspace removed at run end, teardown hook and `openPrPostTeardown` as before, its sessions deleted when each workflow ends.

## Open questions

1. **Checkout strategy.** Settled by `orchestration-rearch`: on a worker every LumpExecution has its own execution worktree (the main worktree is a discovery slot), so the hand-over is always a worktree. Left for a shared-mode `run` only, which still uses the current checkout.
2. **Closed-detection cost.** One host per branch polling the remote makes N `ls-remote` calls and N ref refreshes (fetches run outside the git lock, each transaction takes it briefly). Proposed: the supervisor checks all registered branches in one pass and signals the hosts. Interval to decide in `followup-host`.
3. **Lumps that do not push** (shared mode, `--no-push`): proposed, no followup is started (there is no branch to close). Confirm in `followup-api`.
4. **Hook name.** Keep `postTeardownWorkspaceFn` / `Command` or rename to `teardownWorkspace` now that it runs once, right before removal. Decide in `workspace-handover`.
5. **Where followup activity shows**: transcript per branch, dashboard, `lumpcode status`. Decide in `followup-api`.
6. **Host survival on a systemd worker.** A detached child stays in the service cgroup and dies when the service stops, unless `KillMode=process` keeps it (the systemd follow-up of `orchestration-rearch`; no unit in that umbrella). Whether to spawn it with `systemd-run --user` instead: measure on the worker in `followup-host`.
