# Requirements: Agent session registry (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `agent-session-registry` · priority **28** · umbrella |
| **Order** | `remove-steps` → `lean-api` → **`agent-session-registry-lump-sessions`** → `followup` → `agent-session-registry-global-sessions` |
| **Decided** | Lump sessions: 2026-12-05/07, grilled with `followup`. Global sessions: not grilled yet. The first idea: `memo.md` (where they differ, this file wins) |
| **Packages** | `@lumpcode/core` (`Agent` session options and fields), `@lumpcode/cli` (registry, `createCliAgent`, presets), `cli-types` / `cli-utils` (types) |

This file is the **canonical contract** for `tickets/lump-sessions`. `tickets/global-sessions` needs its own grill before it starts. It builds on `../lean-api/requirements.md`.

## Problem statement and motivation

Every built-in preset's `teardown` is a no-op: each session a context run creates stays on the worker forever and fills its disk (`memo.md` measured 3.3 GB of Cursor chats on one machine). And a session lives only as long as its context run: nothing can find it again, so `followup` cannot resume the session that wrote the code.

The registry is a foundation, not a followup feature: cleanup alone is worth it for every lump. `followup` is its first user for resuming.

## Key decisions (lump sessions)

| # | Decision |
| --- | --- |
| 1 | **Sessions have a name.** `agent.session({ name })`; omitted, the name is `'default'`. `agent.prompt()` uses the `'default'` session. |
| 2 | **A session is unique by `(lump, context, name)`.** The context name is implicit: the `agent` object is bound to its context. |
| 3 | **Worker-local registry** under `~/.lumpcode/`, one record per session: `{ lump, context, name, branch, command, sessionId, cwd, createdAt }`. Writes take a lock (parallel lump lines share it). It is a record of resources to free, not a status store: git still decides every status. |
| 4 | **In a workflow, the first call with a name in a run creates a new session** and replaces any older record for that key (a context run again after `clean` must not resume a stale session); later calls with that name in the run reuse it. |
| 5 | **Resume** (used by `followup`): `session({ name })` returns the recorded session when the agent can resume it, else a new one, and says which with `resumed: boolean`. |
| 6 | **A session keeps its command.** A resumed session uses the recorded command; asking for another command explicitly fails. |
| 7 | **Resume needs the same path.** Agents store sessions per working directory (Claude Code per encoded `cwd`, Cursor per workspace hash). A branch workspace path depends only on the branch (`.lumpcode/worktrees/<branch>/`), so a workspace removed and recreated at the same path finds its sessions again. A preset that cannot resume gives `resumed: false`; that is not a blocker. |
| 8 | **Default lifetime: the context's workflow.** When a context's workflow ends, its sessions are deleted (record and the agent's own data). The registry exposes the deletion; a caller may keep sessions longer (`followup` keeps them until the branch closes). |
| 9 | **Deletion through a `deleteSession` preset export** (`{ sessionId, workspacePath }`), added to the built-in presets; a preset without it leaves the agent's files and logs it. Known paths: `memo.md`, table "Preset | Session id | Name support | Delete". |
| 10 | **Concurrency**: two prompts on one session at once are the author's concern (as today); the registry only serializes its own writes. |

## Interfaces

```ts
interface SessionOptions extends PromptOptions {
  /** Default 'default'. Unique per (lump, context). */
  name?: string;
}

interface AgentSession {
  readonly command: string;
  readonly sessionId: SessionId;
  readonly name: string;
  /** false: created now (workflow, or resume not possible). */
  readonly resumed: boolean;
  prompt(text: string, options?: PromptOptions): Promise<AgentResult>;
}
```

`SessionOptions.sessionId` (resume by raw id, from `workflow-api`) stays for advanced use and is not recorded under a name.

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `lump-sessions` | 28 | — (umbrella depends on `lean-api`) | Decisions 1–10 |
| `global-sessions` | 55 | `lump-sessions` | Global named sessions and session commands (`memo.md` ideas 1, 2, 4, 5), after its own grill |

## Acceptance criteria (lump sessions)

- Two `agent.session({ name: 'impl' })` calls in one workflow give the same session; `agent.prompt()` uses `'default'` (test).
- After a context's workflow ends, its sessions are gone from the registry and from the agent's storage for each built-in preset with `deleteSession` (integration with real presets where the CI allows, fakes otherwise).
- A session created in a worktree, the worktree removed and recreated at the same path: resume gives `resumed: true` for each preset that supports it; the result per preset is written in the docs (spike folded into the ticket).
- A context run again after `clean` gets a new session, not the stale one (test).
