# Requirements: Sessions docs

| Field | Value |
| --- | --- |
| **Backlog** | `docs` · priority **31** · ticket 5 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `preset-sessions`, `session-sweep`, `session-commands` |
| **Packages** | `packages/apps/cli/DOCS/`, `.agents/memory/`; no code |
| **Contract** | [`../../requirements.md`](../../requirements.md) ("Docs updates") stays canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

The docs say `agent.session()` opens a new session and show coming back to one by raw `sessionId`, an input this group removes. After the group, sessions have names and lifespans, are picked up by name across runs, are cleaned up, and have two commands.

## Goals

1. **`author/workflows.md`: one canonical "Sessions" section**, linked from the others:
   - Anonymous sessions: the writer and reviewer example stays, each call a new session.
   - Names: `agent.session({ name })` gets or creates; `agent.prompt()` is the `'default'` session.
   - Lifespans: `'ephemeral'` (default, ends with the workflow) and `'context'` (shared by every run of the context and its followup); `maxIdleDays` (default 30, a large value to accept never losing it); `lifespan` only applies when the session is created; `fresh: true` to start over; `resumed`.
   - Picking a context session up needs the same workspace path: lumps with one context per branch always get it, multi-context lumps get a new session each run. Link to the preset table in `agents.md`.
   - What ends a session, in operator words: an ephemeral one ends with its workflow (or is cleaned up soon after if the process was killed); a context one ends when its context is finished, after `maxIdleDays` without a prompt, when replaced, or when deleted (`session.delete()`, `session-delete`). A context session cleaned up while a workflow or followup still holds it continues in a new session on its next prompt (logged); a context name taken by a newer session makes the older handle throw. Ephemeral names belong to their workflow: a followup and a workflow both using `agent.prompt()` never share a session.
   - The raw `sessionId` paragraph is replaced by names. A short "Resume or fork a session by hand" note: read the id and workspace from `session-list` (or `session.sessionId` in a log), then run the agent there (`cd <cwd> && claude --resume <id>`, or fork it); continuing a context session by hand mixes your turns into the one the next run picks up, forking does not.
2. **`author/agents.md`**: `sessionExists` and `deleteSession` for custom command modules (signatures, what happens without them, project commands are cleaned up with their version on the discovery branch the run used), and the resume table per built-in preset copied from `../preset-sessions/resume-results.md`.
3. **`reference/migrate-0-12.md`**: the two lines that point `newChat` / `chatIdIndex` to `agent.session({ sessionId })` point to `agent.session({ name })` (link to the Sessions section). If this group ships after 0.12.0, word it for the release it ships in.
4. **`reference/commands.md`**: `session-list` and `session-delete` entries matching the real options and output (run them to check).
5. **`start/worker.md`**: sessions stay on the machine that created them and are cleaned up on their own; link to the Sessions section. No supervisor, orchestrator or executor names.
6. **`.agents/memory`**: `ontology/lump.md` (sessions in one line, pointer to the completed `lump-sessions/requirements.md`), `domain/commands-and-presets.md` (the two preset exports, the loader of D13), `domain/worker.md` (registry file and lock, the sweep in the tick and at `run` start, the `session-deletion` child).

## Non-goals

Followup docs (the `followup` group), the website beyond what renders `DOCS/`.

## Acceptance criteria

- Every option and output shown matches the CLI.
- One canonical Sessions section; other pages link to it rather than re-explain.
- No mention of `login`, `logout` or worker processes.
