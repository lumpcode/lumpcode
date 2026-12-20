# Requirements: Lump sessions

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **28** · type **feature** (group) |
| **Status** | Pending implementation, tickets under `tickets/` |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` (all done, 0.12.0) → **`lump-sessions`** → `followup` |
| **Decided** | 2026-12-05/07, grilled with `followup`. Amended 2026-12-18 (`keep` and `resume`, explicit deletion). Re-verified and regrilled 2026-12-19/20 after `lean-api` landed: optional names, owner pid, idle expiry, sweep, session commands, split into tickets. The first idea: `../../keep/global-agent-sessions/memo.md` (where they differ, this file wins) |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump whose kept sessions live from its workflow into a long-lived followup. Every ticket must keep it buildable |
| **Packages** | `@lumpcode/core` (session options and fields, `CreateAgentInput`, the workflow-end hook), `@lumpcode/cli` (registry, `createCliAgent`, presets, sweep, `session-list` / `session-delete`), `cli-types` / `cli-utils` (re-exported types). `@lumpcode/recipes` unchanged |

This file is the **canonical contract** for the tickets. Types: `types.md` in this folder. A ticket's own `requirements.md` says which part it delivers and how; it does not restate these decisions.

## Problem statement and motivation

Nothing deletes an agent session. `lean-api` removed the command modules' `teardown` export (it was empty in every preset), and `createSession` alone creates sessions: every session a context run opens stays on the worker forever and fills its disk (the registry memo measured 3.3 GB of Cursor chats on one machine).

And a session lives only as long as its context run: nothing can find it again. `followup` cannot resume the session that wrote the code, and a lump cannot keep one conversation across runs (the coordinator lump pattern).

The registry is a foundation, not a followup feature: cleanup alone is worth it for every lump. `followup` is its first user for resuming.

## Goals

- Every session Lumpcode creates is recorded and deleted (record and the agent's data) when its life ends, even when the process running it dies.
- A session can be named, kept beyond its workflow, and resumed by name in a later run of the same context or in its followup.
- Kept sessions cannot pile up: replaced by name, expired when idle, deleted when their context is `finished`, and deletable by hand.

## Non-goals

- Global sessions shared between contexts or lumps, `session show` / `session resume`, opening an agent interactively on a session: `keep/global-agent-sessions`.
- Keeping a session after its context is `finished`.
- Serializing two prompts on one session (the author's concern, as today).
- Changing `followup`: it consumes this contract (`agent` bound to each context, `resume: true`).

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **The name is optional.** `agent.session()` without `name` opens a new anonymous session on every call, as today (two calls, two sessions: the writer and reviewer pattern of the docs and of this repo's backlog lump). `agent.session({ name })` opens or reuses a named session. `agent.prompt()` uses the session named `'default'`, so `agent.session({ name: 'default' })` reaches the same conversation. `keep` and `resume` require a `name` (enforced by the types). |
| 2 | **A named session is unique by `(project, lump, context, name)`.** The project is the registry file; the lump and the context are implicit: the `agent` object is bound to its context. |
| 3 | **Worker-local registry**, one file per project: `~/.lumpcode/workers/<project>/sessions.json`, written under its own lock (`locks/sessions/`, wait mode). The lock is a leaf: nothing else is acquired while it is held, and it is never held while an agent's data is deleted. One record per session, named or anonymous (`SessionRecord` in `types.md`). It records resources to free, not status: git still decides every status. |
| 4 | **Without `resume`, the first call with a name in a workflow creates a new session.** An older record for that key (kept or not) is deleted, record and agent data, and replaced. Later calls with that name in the same workflow reuse it. A context run again after `clean` never resumes a stale session. |
| 5 | **Resume** (`resume: true`): returns the kept session for the key when there is one and the preset says it can be resumed, else creates a new one; `resumed: boolean` says which. Only a kept session can be resumed. A resumed session stays kept; a `keep` object on the call replaces its `maxIdleDays`. A session created by `resume: true` takes the call's `keep` (default: not kept). |
| 6 | **A session keeps its command.** A resumed session uses the recorded command; asking for another command explicitly fails, naming both. |
| 7 | **Resume needs the same path.** Agents store sessions per working directory. A branch workspace path depends only on the branch (`.lumpcode/worktrees/<branch>/`), so a workspace removed and recreated at the same path finds its sessions again. A preset that cannot resume gives `resumed: false`; not a blocker. Each preset's result is verified and written in the docs. |
| 8 | **Default lifetime: the workflow.** When a context's workflow settles (returns, throws, aborts, times out), its sessions that are not kept are deleted, before the commit and push. A deletion failure is logged and never fails the context. |
| 9 | **Owner pid.** Each record stores the process that runs its workflow (`owner: { pid, startId }`, the liveness rule of `domain/locks.md`). A session that is not kept and whose owner is dead belongs to a killed workflow (`stop`, crash, restart): the sweep deletes it. This holds for the worker and for `lumpcode run` alike. |
| 10 | **Keep** (`keep: true` or `keep: { maxIdleDays }`): the session survives its workflow. `true` means 30 days. A kept session is deleted at the first of: idle (no prompt) for `maxIdleDays`; its context seen `finished`; replaced by name (decision 4); `session.delete()`; `session-delete`; the followup bound to its context closing (`followup` decision 6, when followup ships). |
| 11 | **Last use.** `lastUsedAt` is written when a prompt starts and when it ends. An active coordinator never expires; an abandoned one goes after `maxIdleDays`. |
| 12 | **Sweep**: once per orchestrator tick and at the start of each `lumpcode run`, for the project. No throttle: one locked read of a small file. It deletes (record and data) every session that is not kept with a dead owner, every kept session idle longer than its `maxIdleDays`, and every kept session whose context is `finished` (status read from the local remote-tracking refs, no fetch: the tick and `run` refreshed them). Records leave the file under the lock; the agents' data is deleted after the lock is released. |
| 13 | **A failed deletion removes the record anyway** and logs one warning naming the session, the preset and the agent data left. A preset without `deleteSession` behaves the same: its files stay, the log says so. No retry loop. |
| 14 | **`session.delete()`** deletes the session now, record and data, kept or not. A later call with that name creates a new one. |
| 15 | **What a preset gives** (command module exports, `types.md`): `createSession` (exists); `sessionExists({ sessionId, workspacePath })` to check a session can be resumed (absent: never resumed, `resumed: false`); `deleteSession({ sessionId, workspacePath })` (absent: data left, logged). Keeping needs nothing from a preset. Built-in presets: `claude-code`, `cursor`, `codex`, `copilot`, `opencode`, `grok` (unlisted, no docs mention). Known storage: `../../keep/global-agent-sessions/memo.md`, table "Preset \| Session id \| Name support \| Delete". |
| 16 | **A raw `sessionId`** (`agent.session({ sessionId })`) is not recorded and never deleted: Lumpcode did not create it. It cannot take `name`, `keep` or `resume`. |
| 17 | **Commands**: `session-list [--lump] [--context] [--json]` prints lump, context, name (`—` when anonymous), command, kept, owner live, last use and idle days; `session-delete --lump <lump> [--context <c>] [--name <n>]` deletes every match (record and data), prints what it deleted, and does nothing without a match. Both read the current project. |

## Proposed behavior and UX

```ts
export default defineLump({
  contexts: ['add-auth'],
  async workflow({ agent }) {
    const writer = await agent.session({ name: 'writer', keep: { maxIdleDays: 14 } });
    await writer.prompt('Implement the item.');
    const reviewer = await agent.session(); // anonymous: deleted when the workflow ends
    await reviewer.prompt('Review the change.');
    return { message: 'done' };
  },
});

// Next run of 'add-auth' (or its followup):
const writer = await agent.session({ name: 'writer', resume: true });
writer.resumed; // true on claude-code when kept and still on disk
```

```text
$ lumpcode session-list --lump backlog
LUMP     CONTEXT   NAME     COMMAND      KEPT  OWNER  LAST USE          IDLE
backlog  add-auth  writer   claude-code  14d   dead   2026-12-19 10:02  1d
backlog  add-auth  default  claude-code  no    live   2026-12-20 08:41  0d

$ lumpcode session-delete --lump backlog --context add-auth --name writer
Deleted 1 session: backlog / add-auth / writer (claude-code 3f2a…).
```

## Technical approach

- **Core**: `SessionOptions` gains `name`, `keep`, `resume`; `AgentSession` gains `name`, `resumed`, `delete()`. `CreateAgentInput` gains `lumpName`, `branchName`, `baseBranch` and `onWorkflowEnd(callback)`: `runContextList` calls the registered callbacks once after the workflow settles, before commit and push, logging and swallowing their errors. Core's own default agent (no host `createAgent`) keeps sessions in memory and gives `resumed: false`.
- **CLI**: `createCliAgent` receives the registry (project, global folder) and records each session it creates; wraps `prompt` to write `lastUsedAt`; registers `onWorkflowEnd` to delete its non-kept sessions. The registry is one util (`sessionRegistry`) used by `createCliAgent`, the sweep and the commands. Deleting a session (record, then `deleteSession`, then the warning on failure) is one function the four callers share.
- **Presets** are shipped files kept current by `lean-api`'s preset version sync: the new exports reach installed presets through it.
- **Sweep**: one util (`sweepSessions`) called by `runOrchestratorTick` and by the run command before planning.

## Testing strategy

Integration with real fixtures in `os.tmpdir()`: a fake `~/.lumpcode`, a real repo with a bare remote for the `finished` check, a fake preset module that records `deleteSession` and `sessionExists` calls. Real presets only where CI has the agent (`claude-code` resume and delete through `CLAUDE_CONFIG_DIR`). Owner liveness with a spawned child process that is killed. No test reads the user's real `~/.claude` or `~/.lumpcode`.

## Docs updates

`author/workflows.md` (sessions: names, keep, resume, lifetime), `author/agents.md` (preset exports `sessionExists`, `deleteSession` for custom command modules; resume table per preset), `reference/commands.md` (`session-list`, `session-delete`), `start/worker.md` (where sessions live, the sweep). `.agents/memory`: ontology `lump.md` and `worker.md`, domain `commands-and-presets.md` and `worker.md`. Done by the `docs` ticket; the others keep docs out.

## Acceptance criteria

- Two `agent.session({ name: 'impl' })` calls in one workflow give the same session; two `agent.session()` calls give two; `agent.prompt()` and `agent.session({ name: 'default' })` share one.
- After a workflow settles (return, throw, abort), its sessions that are not kept are gone from the registry and from the agent's storage for each preset with `deleteSession`.
- A killed executor's sessions that are not kept are deleted by the next sweep; a live `lumpcode run`'s are not.
- `keep: true` in a run, then `resume: true` with the same name in the next run of the same context: the same session, `resumed: true` on `claude-code`. Without `keep`, `resumed: false`. Resuming with another explicit command fails.
- A context run again with the same name and no `resume` gets a new session; the old kept one is deleted.
- A kept session idle longer than its `maxIdleDays`, or whose context is `finished`, is deleted by the sweep. A failed deletion removes the record and logs once.
- `session.delete()` and `session-delete` delete the session, record and data.
- Each built-in preset's resume after a worktree is recreated at the same path is verified and written in the docs.
- The coordinator pattern (`pattern.md`) still type-checks against the shipped types.

## Tickets

| Order | Ticket | Delivers | Depth |
| --- | --- | --- | --- |
| 1 | `named-sessions` | Core types and the workflow-end hook, the registry, `createCliAgent` (names, keep, resume, replace, `delete()`, `lastUsedAt`, owner), deletion at workflow end; end to end with `claude-code` | Captured (+ `expect.yml`) |
| 2 | `preset-sessions` | `sessionExists` and `deleteSession` in every other built-in preset; resume after a recreated worktree verified per preset | Captured (+ `expect.yml`) |
| 3 | `session-sweep` | Dead owners, idle expiry, `finished` contexts; every tick and at each run start | Captured (+ `expect.yml`) |
| 4 | `session-commands` | `session-list`, `session-delete` | Captured (+ `expect.yml`) |
| 5 | `docs` | Author, reference and worker docs, memory | Captured (+ `expect.yml`) |

Tickets 2, 3 and 4 depend on 1 and can run side by side; `docs` depends on 2, 3 and 4. Each ticket runs `[req, impl]`: an agent writes its `requirements.md` from this file, `types.md` and its `expect.yml`, then implements.
