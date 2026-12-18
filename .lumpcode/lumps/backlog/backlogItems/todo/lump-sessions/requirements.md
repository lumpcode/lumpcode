# Requirements: Lump sessions

| Field | Value |
| --- | --- |
| **Backlog** | `lump-sessions` · priority **28** |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` → **`lump-sessions`** → `followup`. Global named sessions and session commands: `keep/global-agent-sessions` (not grilled) |
| **Decided** | 2026-12-05/07, grilled with `followup`. Amended 2026-12-18 (`keep` and `resume` as two options, explicit deletion, lifetime of kept sessions), discussed with the coordinator lump pattern. The first idea: `keep/global-agent-sessions/memo.md` (where they differ, this file wins) |
| **Pattern to keep possible** | `../../keep/coordinator-lump/pattern.md`: a lump whose sessions live from its workflow into a long-lived followup. Each ticket refined from this file must keep it buildable |
| **Packages** | `@lumpcode/core` (`Agent` session options and fields), `@lumpcode/cli` (registry, `createCliAgent`, presets), `cli-types` / `cli-utils` (types) |

This file is the **canonical contract** for this item. It builds on `../lean-api/requirements.md`.

## Problem statement and motivation

Every built-in preset's `teardown` is a no-op: each session a context run creates stays on the worker forever and fills its disk (the registry memo measured 3.3 GB of Cursor chats on one machine). And a session lives only as long as its context run: nothing can find it again, so `followup` cannot resume the session that wrote the code, and a lump cannot keep one conversation across several runs (the coordinator lump pattern).

The registry is a foundation, not a followup feature: cleanup alone is worth it for every lump. `followup` is its first user for resuming.

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **Sessions have a name.** `agent.session({ name })`; omitted, the name is `'default'`. `agent.prompt()` uses the `'default'` session. Four operations on a named session: **create** (the default), **keep** (`keep: true`), **resume** (`resume: true`) and **delete** (`session.delete()`). Keeping is about the lifetime, resuming about which session to use: the two options are independent. |
| 2 | **A session is unique by `(lump, context, name)`.** The context name is implicit: the `agent` object is bound to its context. |
| 3 | **Worker-local registry** under `~/.lumpcode/`, one record per session: `{ lump, context, name, branch, command, sessionId, cwd, createdAt }`. Writes take a lock (parallel lump lines share it). It is a record of resources to free, not a status store: git still decides every status. |
| 4 | **Without `resume`, the first call with a name in a run creates a new session** and replaces any older record for that key (a context run again after `clean` must not resume a stale session); later calls with that name in the run reuse it. Same in `workflow` and in `followup`. |
| 5 | **Resume** (`resume: true`, in `workflow` or `followup`): returns the recorded session when one is kept for the key and the agent can resume it, else creates a new one, and says which with `resumed: boolean`. Only a kept session can be resumed: a session that is not kept is gone once its workflow ends. |
| 6 | **A session keeps its command.** A resumed session uses the recorded command; asking for another command explicitly fails. |
| 7 | **Resume needs the same path.** Agents store sessions per working directory (Claude Code per encoded `cwd`, Cursor per workspace hash). A branch workspace path depends only on the branch (`.lumpcode/worktrees/<branch>/`), so a workspace removed and recreated at the same path finds its sessions again. A preset that cannot resume gives `resumed: false`; that is not a blocker. |
| 8 | **Default lifetime: the context's workflow.** When a context's workflow ends, its sessions that are not kept are deleted (record and the agent's own data). |
| 8a | **Keep** (`keep: true`): the session is not deleted at the end of the workflow. Kept is a property of the record, set when the session is created; a later `resume: true` on it keeps it kept. A kept session is deleted (record and agent data) at the first of: **its context is seen `finished`** (any status check that reads it: a run's discovery, the followup's closed detection); **the followup bound to its context closes** (`followup` decision 6); **an explicit deletion**. Keeping a session after its context finished may become an option later; not now. |
| 8b | **Explicit deletion**: `session.delete()` deletes the session now (record and agent data), kept or not. A later call with that name creates a new one. Session commands (list, delete from the CLI) stay in `keep/global-agent-sessions`. |
| 9 | **What a preset gives**: create a session with a known id (done today in every preset); resume an id, with a reliable check that the id can be resumed (only `claude-code` has one today, `claudeCodeSessionExists`; the others need theirs, or `resumed: false`); delete through a `deleteSession` preset export (`{ sessionId, workspacePath }`), added to the built-in presets; a preset without it leaves the agent's files and logs it. Keeping needs nothing from a preset: it is the registry's. Known paths: `keep/global-agent-sessions/memo.md`, table "Preset | Session id | Name support | Delete". |
| 10 | **Concurrency**: two prompts on one session at once are the author's concern (as today); the registry only serializes its own writes. |

## Interfaces

```ts
interface SessionOptions extends PromptOptions {
  /** Default 'default'. Unique per (lump, context). */
  name?: string;
  /** Default false. Not deleted when the workflow ends (decision 8a). */
  keep?: boolean;
  /** Default false. Resume the kept session for this name if any (decision 5). */
  resume?: boolean;
}

interface AgentSession {
  readonly command: string;
  readonly sessionId: SessionId;
  readonly name: string;
  /** false: created now (workflow, or resume not possible). */
  readonly resumed: boolean;
  prompt(text: string, options?: PromptOptions): Promise<AgentResult>;
  /** Deletes the session now: record and agent data (decision 8b). */
  delete(): Promise<void>;
}
```

`SessionOptions.sessionId` (resume by raw id, from `workflow-api`) stays for advanced use and is not recorded under a name.

## Acceptance criteria

- Two `agent.session({ name: 'impl' })` calls in one workflow give the same session; `agent.prompt()` uses `'default'` (test).
- After a context's workflow ends, its sessions are gone from the registry and from the agent's storage for each built-in preset with `deleteSession` (integration with real presets where the CI allows, fakes otherwise).
- A session created in a worktree, the worktree removed and recreated at the same path: resume gives `resumed: true` for each preset that supports it; the result per preset is written in the docs (spike folded into the ticket).
- A context run again after `clean` gets a new session, not the stale one (test).
- `keep: true` in a run, then `resume: true` with the same name in the next run of the same context: the same session, `resumed: true` on `claude-code` (integration). Without `keep`, the next run's `resume: true` gives `resumed: false`.
- A kept session is deleted when its context is seen `finished`, and by `session.delete()` (test).
