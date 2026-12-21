# Requirements: Lump sessions

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **28** · type **feature** (group) |
| **Status** | Pending implementation, tickets under `tickets/` |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` (all done, 0.12.0) → **`lump-sessions`** → `followup` |
| **Decided** | 2026-12-05/07, grilled with `followup`; amended 2026-12-18. Re-verified after `lean-api` and regrilled 2026-12-19/20, then reviewed: `lifespan` replaces `keep` and `resume`, get-or-create by name, newest wins, same directory to resume, owner pid, idle expiry, a sweep that runs no user code, session commands. The first idea: `../../keep/global-agent-sessions/memo.md` (where they differ, this file wins) |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump whose context sessions live from its workflow into a long-lived followup. Every ticket must keep it buildable |
| **Packages** | `@lumpcode/core` (session options and fields, `onScopeEnd`), `@lumpcode/cli` (registry, `createCliAgent`, presets, sweep, deletion child, `session-list` / `session-delete`), `cli-types` / `cli-utils` (re-exported types), `@lumpcode/recipes` (tests that build a fake `AgentSession` only) |

This file is the **canonical contract** for the tickets. Types: `types.md` in this folder. A ticket's own `requirements.md` scopes it; on a conflict, this file wins.

## Problem statement and motivation

Nothing deletes an agent session. `lean-api` removed the command modules' `teardown` export (it was empty in every preset), and `createSession` alone creates sessions: every session a context run opens stays on the worker forever and fills its disk (the registry memo measured 3.3 GB of agent chats on one machine).

And a session lives only as long as its workflow: nothing can find it again. `followup` cannot pick up the session that wrote the code, and a lump cannot keep one conversation across runs (the coordinator lump pattern).

The registry is a foundation, not a followup feature: cleanup alone is worth it for every lump. `followup` is its first user for picking sessions up.

## Goals

- Every session Lumpcode creates is recorded and deleted (record and the agent's data) when its life ends, even when the process running it was killed.
- A session can be named and given the lifespan of its context, so a later workflow of that context, or its followup, picks it up by name.
- Context sessions cannot pile up: deleted when their context is `finished`, when idle too long, when replaced, or by hand.
- Cleanup never runs user code in the long-lived worker processes, nor slows the tick.

## Non-goals

- Global sessions that outlive their context (`lifespan: 'global'` later, `keep/global-agent-sessions`), `session show` / `session resume`, opening an agent interactively on a session.
- When a followup's ephemeral sessions end: `followup` decides its own scopes (D10).
- Serializing two prompts on one session (the author's concern, as today).

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **Three lifespans, two here.** `'ephemeral'` (default): the session ends with the agent's scope (a workflow; a followup defines its own). `'context'`: the session is shared by every workflow of its context and by its followup, until the context ends (D11). `'global'` is reserved for `keep/global-agent-sessions`. |
| 2 | **`agent.session()` without `name`** opens a new anonymous ephemeral session on every call, as today (the writer and reviewer pattern of the docs and of this repo's backlog lump). `agent.prompt()` uses the session named `'default'`. |
| 3 | **`agent.session({ name })` gets or creates**, resolving the name in this order: (1) this scope's own open sessions, in memory: the same handle, whatever its lifespan; (2) the registry, `'context'` records only: a context session recorded by an earlier scope is resumed when it can be (D5), `resumed: true`; or replaced by a new `'context'` session when it cannot, `resumed: false`; (3) else a session is created with the call's `lifespan`, `resumed: false`. A `'context'` name is unique by `(project, lump, context, name)`: creating one replaces any older `'context'` record with that key (record and data deleted). An ephemeral name belongs to its scope: it is never looked up in the registry nor replaced by another scope, so a workflow and its followup can both use `'default'`. `lifespan` only matters at creation: repeating the session's own lifespan is allowed; another one throws (`Session "x" is ephemeral; it cannot be opened as 'context'.`), in the scope and against a `'context'` record alike. `maxIdleDays` passed on an open or resumed context session replaces the recorded value |
| 4 | **`fresh: true`** deletes any existing session with that name (record and data) before creating one. |
| 5 | **Resume conditions.** A recorded `'context'` session is resumed only when: its `cwd` is the current workspace path (agents store sessions per directory; a multi-context branch has a new worktree path each run); the resolved command (the call's, else the lump's default) is the recorded one; and the command module's `sessionExists` resolves true. Another resolved command: with an explicit command the call throws, naming both; with the default command the record is replaced. A different `cwd` or `sessionExists` false (or absent): the record is replaced. The replacement is a `'context'` session even when the call omits `lifespan`, with the call's `maxIdleDays` or else the recorded one. Each replacement logs one line saying why |
| 6 | **The newest session wins a context name.** Before each prompt, a `'context'` handle reads its record by key: its own `sessionId`, update `lastUsedAt` and run; no record (expired, swept, deleted by hand), create a new session through the command's `createSession` (as a first call would; never reuse the old id: an agent that picks its ids cannot recreate it), record it under the same name, lifespan and `maxIdleDays`, log `Session "<name>" of <context> was deleted (<reason if known>); continuing in a new session.`, and run; another `sessionId` under its name, throw `Session "<name>" of <context> was replaced by a newer one.`. `session.sessionId` is a getter that follows the handle's current id. Ephemeral handles do none of this: their record is written once at creation and removed at scope end. After the handle's own `delete()`, `prompt()` throws. All failures of `agent.session()` and these of `prompt()` are throws (author mistakes or a lost name), never a `Result` |
| 7 | **Registry.** One file per project, `~/.lumpcode/workers/<project>/sessions.json`, under its own lock (`locks/sessions/`, wait mode). The lock is a leaf: nothing else is taken while it is held, and agent data is never deleted while it is held. One record per session, named or anonymous, keyed by `sessionId` (`SessionRecord` in `types.md`). It records resources to free, not status: git still decides every status. |
| 8 | **Registry robustness.** Written atomically (temp file, rename); unknown fields are kept on rewrite. An unparsable file is renamed to `sessions.json.broken` (replacing an older one), logged once, and read as empty. A `version` higher than this CLI knows: the registry is read-only for this process (no record written, no sweep, one warning); sessions still work, unrecorded. |
| 9 | **Owner.** Each record stores the process that runs its scope (`owner: { pid, startId }`, the liveness rule of `domain/locks.md`), updated when a session is resumed. |
| 10 | **Ephemeral end.** When a scope ends, its ephemeral sessions are deleted (record and data), in that process, with the modules it already loaded. Core ends a workflow's scope after the workflow settles (return, throw, abort, timeout), before commit and push, through `CreateAgentInput.onScopeEnd`; a failure is logged and never fails the context. A killed process never ends its scope: the sweep catches its sessions (D12). |
| 11 | **Context end.** A `'context'` session is deleted (record and data) at the first of: its context seen `finished`; no prompt for `maxIdleDays` (default 30; a large value for an author who accepts the risk of losing it never); replaced (D3, D4, D5); `session.delete()`; `session-delete`; the followup bound to its context closing (when `followup` ships). Expiry applies even while a process holds the session: its next prompt continues in a new session (D6) |
| 12 | **Sweep**, once per orchestrator tick (after the ref refresh) and at the start of each `lumpcode run` (both modes). Under the registry lock it takes every record that is ephemeral with a dead owner, `'context'` and idle past its `maxIdleDays`, or `'context'` with its context `finished`. The status is a local `git log` on the remote-tracking refs as they are (no fetch; a stale ref only delays a deletion), read before the lock; a failed read skips that group. The sweep runs no user code, never waits for agent CLIs, never throws: it hands the taken records to the deletion child (D13) and returns. |
| 13 | **Deletion child.** A short-lived process (an internal entry, like branch discovery), started without waiting, that deletes the agents' data of the records it is given. It loads each record's command module as the run did: a built-in preset from the installed presets; a global command from `~/.lumpcode/commands/`; a project command from a discovery worktree slot moved to the latest `origin/<record.discoveryBranch>` (the branch the executor loaded the lump and its commands from), with the slot lock in wait mode like branch discovery (all slots busy: it waits); shared mode: the current checkout. An inline function or module cannot be loaded. `session-delete` uses the same loader and deletion function, inline |
| 14 | **A failed deletion never keeps a record.** Records leave the registry first; a module that cannot be loaded, has no `deleteSession`, or throws gives one warning naming lump, context, name, command, `sessionId` and "agent data left". No retry. |
| 15 | **`session.delete()`** deletes the session now (record and data), whatever its lifespan. A later call with that name creates a new one. |
| 16 | **What a preset gives**: `createSession` (exists); `sessionExists({ sessionId, workspacePath })` (absent: never resumed); `deleteSession({ sessionId, workspacePath })` (absent: data left, logged). Storage locations come from the agent's own env vars (`CLAUDE_CONFIG_DIR`, `GROK_HOME`…), never from prompt options. Built-in presets: `claude-code`, `codex`, `copilot`, `opencode`, `grok`, `antigravity`. Known storage: `../../keep/global-agent-sessions/memo.md`, table "Preset \| Session id \| Name support \| Delete" (written before `cursor` became `grok` and `antigravity` came). |
| 17 | **No `sessionId` input.** The `agent.session({ sessionId })` option (nightlies only, never released) is removed from the type: every session comes from the preset's `createSession` (or the UUID fallback) and is recorded. No removal message. The id stays readable as `session.sessionId`, in the registry, and in `session-list`, so an operator can resume or fork a session by hand in the agent (`cd <cwd> && claude --resume <id>`). The command-ownership map of `createCliAgent` goes with it. |
| 18 | **Commands**: `session-list [--lump] [--context] [--json]` prints lump, context, name (`—` when anonymous), command, session id (full), lifespan, owner (`live` / `dead`), last use and idle days (`--json` adds `cwd` and every record field); `session-delete --lump <lump> [--context <c>] [--name <n>]` deletes every match (record and data), prints what it deleted, and does nothing without a match. Both read the current project. |

## Proposed behavior and UX

```ts
export default defineLump({
  contexts: ['add-auth'],
  async workflow({ agent }) {
    const writer = await agent.session({ name: 'writer', lifespan: 'context', maxIdleDays: 14 });
    await writer.prompt(writer.resumed ? 'Address the review comments.' : 'Implement the item.');
    const reviewer = await agent.session(); // anonymous, ephemeral
    await reviewer.prompt('Review the change.');
    return { message: 'done' };
  },
});

// The next run of 'add-auth', or its followup:
const writer = await agent.session({ name: 'writer' }); // resumed: true when still there
// Start over on purpose:
const writer = await agent.session({ name: 'writer', lifespan: 'context', fresh: true });
```

```text
$ lumpcode session-list --lump backlog
LUMP     CONTEXT   NAME     COMMAND      SESSION ID                            LIFESPAN     OWNER  LAST USE          IDLE
backlog  add-auth  default  claude-code  9b1e0d2a-7c4f-4a8e-b3d2-1f6e5c4b3a29  ephemeral    live   2026-12-20 08:41  0d
backlog  add-auth  writer   claude-code  3f2a9c1e-5b7d-4e21-9a0c-8d1f2e3b4c5d  context 14d  dead   2026-12-19 10:02  1d

$ lumpcode session-delete --lump backlog --context add-auth --name writer
Deleted 1 session:
backlog / add-auth / writer (claude-code 3f2a9c1e-5b7d-4e21-9a0c-8d1f2e3b4c5d)
```

## Technical approach

- **Core**: `SessionOptions` becomes a named or anonymous union; `AgentSession` gains `name`, `resumed`, `delete()`; `CreateAgentInput` gains `onScopeEnd(callback)`, which `runContextList` runs in a `finally` of `runWorkflow`, before commit and push. Core's own default agent (no host `createAgent`) applies D2 to D4 in memory and always gives `resumed: false`.
- **CLI**: `createCliAgent` gets the registry, `lumpName`, the resolved base branch and the discovery branch from `jsConfigToRunLumpInput`. The command loader keeps `sessionExists` and `deleteSession` when it copies a module. One util owns the registry (`sessionRegistry`), one the deletion (`deleteSessionData`, with the loader of D13), one the sweep (`sweepSessions`).
- **Presets** are shipped files kept current by the preset version sync: the new exports reach installed presets through it.

## Testing strategy

Integration with real fixtures in `os.tmpdir()`: a fake `~/.lumpcode`, a real repo with a bare remote for `finished`, a fake command module that records `sessionExists` / `deleteSession` calls, spawned child processes for owner liveness and concurrent registry writes. Real presets only where CI has the agent (`claude-code` through `CLAUDE_CONFIG_DIR`). No test reads the user's real `~/.claude`, `~/.grok` or `~/.lumpcode`.

## Docs updates

`author/workflows.md` (sessions: names, lifespans, `fresh`, what ends a session, resuming or forking a session by hand), `reference/migrate-0-12.md` (its two `sessionId` lines point to `agent.session({ name })`), `author/agents.md` (`sessionExists`, `deleteSession` for custom command modules; the resume table per preset), `reference/commands.md` (`session-list`, `session-delete`), `start/worker.md` (where sessions live, how they are cleaned up). `.agents/memory`: ontology `lump.md` and `worker.md`, domain `commands-and-presets.md` and `worker.md`. Done by the `docs` ticket; the others keep docs out.

## Acceptance criteria

- Two `agent.session({ name: 'impl' })` calls in a scope give one session; two `agent.session()` calls give two; `agent.prompt()` and `agent.session({ name: 'default' })` share one.
- A `'context'` session created in one run is resumed by name in the next run of its context in the same workspace path (`resumed: true` on `claude-code`); in another path, or after `fresh: true`, a new one replaces it.
- After a workflow settles (return, throw, abort), its ephemeral sessions are gone from the registry and from the agent's storage.
- A context handle whose record was swept continues in a new session (new id, recorded, logged) on its next prompt, for every preset; a handle whose name was taken by a newer session throws on its next prompt.
- A workflow and a followup of one context both using `agent.prompt()` get two separate ephemeral `'default'` sessions.
- The sweep deletes ephemeral sessions of a killed process, `'context'` sessions idle past `maxIdleDays`, and `'context'` sessions of a `finished` context; the tick and `run` never wait for an agent CLI and load no user code.
- `session.delete()` and `session-delete` delete the session, record and data; a failed deletion removes the record and logs once.
- `sessionId` is no longer a session option; `session-list` shows each session's full id.
- Each built-in preset's resume after its worktree is recreated at the same path is verified and written in the docs.
- The coordinator pattern (`pattern.md`) type-checks against the shipped types.

## Tickets

| Order | Ticket | Delivers | Depth |
| --- | --- | --- | --- |
| 1 | `named-sessions` | Core types and `onScopeEnd`, the registry, `deleteSessionData`, `createCliAgent` (get or create, lifespans, `fresh`, resume conditions, newest wins, `delete()`, owner, `lastUsedAt`), ephemeral end; the loader keeps the new exports; end to end with `claude-code` | Specified (+ `expect.yml`) |
| 2 | `preset-sessions` | `sessionExists` and `deleteSession` in every other built-in preset; resume after a recreated worktree verified per preset | Specified (+ `expect.yml`) |
| 3 | `session-sweep` | `loadSessionCommandModule`, the deletion child, `sweepSessions` in the tick and at `run` start | Specified (+ `expect.yml`) |
| 4 | `session-commands` | `session-list`, `session-delete` | Specified (+ `expect.yml`) |
| 5 | `docs` | Author, reference and worker docs, memory | Specified (+ `expect.yml`) |

Ticket 1 first; tickets 2 and 3 after it, side by side; ticket 4 after 3 (it uses the loader); `docs` last. Each ticket is specified (`requirements.md` and `expect.yml` in its folder) and runs `[impl]`, inherited from this item.
