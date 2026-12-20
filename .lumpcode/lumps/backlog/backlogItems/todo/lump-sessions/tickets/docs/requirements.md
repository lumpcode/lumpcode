# Requirements: Sessions docs

| Field | Value |
| --- | --- |
| **Backlog** | `docs` · priority **30** · ticket 5 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | `preset-sessions`, `session-sweep`, `session-commands` |
| **Packages** | `packages/apps/cli/DOCS/`, `.agents/memory/`; no code |
| **Contract** | [`../../requirements.md`](../../requirements.md) ("Docs updates") stays canonical. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

The docs say `agent.session()` opens a new session and show resuming by raw `sessionId`. After the group, sessions have names, can be kept and resumed, are cleaned up, and have two commands.

## Goals

1. **`author/workflows.md`: one canonical "Sessions" section**, linked from the others:
   - Anonymous sessions: the writer and reviewer example stays, each call a new session.
   - Names: `agent.session({ name })` reuses within a workflow; `agent.prompt()` is the `'default'` session.
   - Keep and resume: `keep: true` (30 days without a prompt) or `keep: { maxIdleDays }`; `resume: true` and `resumed`; a resumed session keeps its command; resuming needs the same workspace path, link to the preset table in `agents.md`.
   - Lifetime, in operator words: a session that is not kept ends with its workflow (or is cleaned up soon after if the process was killed); a kept one ends when idle too long, when its context is finished, when the same name is opened again without `resume`, or when deleted (`session.delete()`, `session-delete`).
   - The raw `sessionId` paragraph becomes a short advanced note (not recorded, never deleted).
2. **`author/agents.md`**: `sessionExists` and `deleteSession` for custom command modules (signatures, what happens without them), and the resume table per built-in preset copied from `../preset-sessions/resume-results.md`, `grok` left out (AGENTS.md: no grok mention until `remove-cursor-preset`).
3. **`reference/commands.md`**: `session-list` and `session-delete` entries matching the real options and output (run them to check).
4. **`start/worker.md`**: sessions stay on the worker that created them and are cleaned up on their own; link to the Sessions section. No supervisor, orchestrator or executor names.
5. **`.agents/memory`**: `ontology/lump.md` (sessions in one line, pointer to the completed `lump-sessions/requirements.md`), `domain/commands-and-presets.md` (the two preset exports), `domain/worker.md` (registry file and lock, the sweep in the tick and at `run` start).

## Non-goals

Followup docs (the `followup` group), the website beyond what renders `DOCS/`.

## Acceptance criteria

- Every option and output shown matches the CLI.
- One canonical Sessions section; other pages link to it rather than re-explain.
- No mention of `grok`, `login`, `logout` or worker processes.
