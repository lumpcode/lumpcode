# Learnings

## Expected

Ticket 5 of `lump-sessions` (`requirements.md`, `expect.yml`; no `testPlan.md`; contract: the parent's "Docs updates"). Docs only, no code:

- `DOCS/author/workflows.md`: one canonical Sessions section covering anonymous sessions, names, `agent.prompt()` as `'default'`, lifespans, `maxIdleDays`, `fresh`, `resumed`, same workspace path, what ends a session, and `session.delete()`. The raw `sessionId` paragraph is replaced, and a "Resume or fork a session by hand" note is added. Estimate +70/−4.
- `DOCS/author/agents.md`: `sessionExists` / `deleteSession` for custom modules and the per-preset resume table from `preset-sessions/resume-results.md` (+35).
- `DOCS/reference/migrate-0-12.md`: its two `sessionId` lines point to `agent.session({ name })` (±2).
- `DOCS/reference/commands.md`: `session-list` and `session-delete`, checked against the real CLI (+30).
- `DOCS/start/worker.md`: where sessions live and that they are cleaned up on their own, with no worker process names (+12).
- `.agents/memory`: `ontology/lump.md` (+3/−1), `domain/commands-and-presets.md` (+3) and `domain/worker.md` (+4).

## Landed

Working tree; the marker commit does not exist yet.

- `packages/apps/cli/DOCS/author/workflows.md` (+58/−3): a new `## Sessions` section with the subsections Anonymous sessions, Names, Lifespans (example and option table), What ends a session, and Resume or fork a session by hand (`claude --resume <id>`, `--fork-session`). The `sessionId` paragraph is removed, and Talk to the agent links to the section.
- `packages/apps/cli/DOCS/author/agents.md` (+39): a `### Sessions per preset` table under Shipped presets (storage, deletion, resume after recreate, verified or not), plus `sessionExists` / `deleteSession` under Custom command module (an example, a table of what each export gets and what happens without it, and where a record's module is loaded from).
- `packages/apps/cli/DOCS/reference/migrate-0-12.md` (+2/−2).
- `packages/apps/cli/DOCS/reference/commands.md` (+41): a new `## Sessions` group with both commands. The output and options shown were taken from the built CLI run against a temporary project and registry.
- `packages/apps/cli/DOCS/start/worker.md` (+9): an `## Agent sessions` section.
- `packages/apps/cli/DOCS/config/types.md` (+12/−3): see Gap.
- `.agents/memory/ontology/lump.md` (+4/−1), `domain/commands-and-presets.md` (+3) and `domain/worker.md` (+6, a new `## Sessions` part).

Checks:

- The new code examples typecheck against the workspace sources (a temporary probe in `cli-utils`, `tsc -p tsconfig.typecheck.json`, removed afterwards).
- Every relative link and anchor in the changed pages resolves.
- The website's `docsLinks` and `installPrompt` tests pass.
- No code changed, so the package suites were not rerun.

## Gap

- `DOCS/config/types.md` is not in `expect.yml`. It still showed `SessionOptions { sessionId?: string }`, which went against the "every option shown matches the CLI" criterion. It now shows `name` / `lifespan` / `maxIdleDays` / `fresh`, the new `AgentSession` fields and `delete()`, and the module's `sessionExists` / `deleteSession`.
- The parent's "Docs updates" also names `ontology/worker.md`; this ticket's `requirements.md` and `expect.yml` do not, and it was left unchanged.
- The line counts are close to the estimates: `workflows.md` is +58 (estimate +70), `commands.md` +41 (+30), `worker.md` +9 (+12) and memory `worker.md` +6 (+4).

## Adjustments

- The real CLI output differs from the parent's mock-up in three ways. The docs show the real output.
  - `IDLE` is a bare number (`1`), not `1d`.
  - `session-delete` prints `Deleted 1 session(s):`.
  - `--json` puts the records in the `data` field of the usual `{ messages, data }` envelope.
- On a context name, a different explicit command throws. A different default command replaces the session. The docs say "another command passed explicitly throws" and list a changed default command among the replacement reasons.
- In the per-preset table, only `claude-code` reads "Yes, verified". The other rows keep resume-results' "Expected" or "Unknown" and say "not verified".

## Review

Docs-only change, so there is no race, crash or test to attack; each claim was checked against the code instead, and the website `docsLinks` test reran green after the fixes.

Problems found and fixed:

- `.agents/memory/ontology/worker.md` was left stale: its internal entry list stopped at `supervisor`, though `InternalEntryName` now includes `session-deletion` (`utils/internalEntry/main.ts:36`). Cause: spec gap (the parent's "Docs updates" names `ontology/worker.md`, this ticket's requirements and expect.yml do not). Fix: a "Session deletion child" / "Session registry" entry, and `session-deletion` added to the entry list.
- `author/workflows.md` said a killed run's session is "cleaned up soon after", and said nothing about when idle or finished sessions go. The sweep only runs in the worker's tick and at the start of `lumpcode run` (`orchestratorTick/main.ts:283`, `commands/run/main.ts:91`), so without a worker nothing is cleaned up until the next run. Cause: implementation error (spec wording "soon after" assumed a worker). Fix: one sentence under What ends a session.
- `author/agents.md` said a project command is always loaded from the discovery branch the run used. That holds only on a worker: shared mode reads the current checkout (`deleteSessionData/main.ts:107-115`). Cause: ambiguous spec (it described dedicated mode only). Fix: a parenthesis about running without a worker.
- `start/worker.md` said "a workflow's sessions are deleted when it ends", which contradicts the next bullet on `'context'` sessions. Cause: implementation error. Fix: "a session that lives for one workflow (the default)".
- `ontology/lump.md` had a double blank line. Fix: removed.

Checked and sound:

- `session-list` / `session-delete` options, columns, `—` for anonymous, `context <n>d`, `No sessions.`, `No session matches.`, `Deleted N session(s):`, `describeSessionRecord` format and the `agent data left` warning all match `commands/session-*/main.ts` and `deleteSessionData/main.ts:15,49`.
- The quoted errors and logs (lifespan mismatch, `replaced (other workspace path)`, `was deleted; continuing`, `replaced by a newer one`) match `createCliAgent/main.ts:300-304,417,440,454`.
- An explicit other command throws and a changed default command replaces the session (`notResumableReason`, `createCliAgent/main.ts:369-386`); `fresh` deletes both the in-scope handle and the context record; passing `maxIdleDays` again updates the record; `lifespan`/`maxIdleDays`/`fresh` without `name` throw (`validateSessionOptions`).
- The `types.md` `AgentSession` / `SessionOptions` / module exports match `core/src/types/Agent.ts` and `cli/src/types/AgentCommandModule.ts` (the named/anonymous union is shown flattened, which is acceptable for docs).
- The per-preset table matches `preset-sessions/resume-results.md`; only `claude-code` claims verified.
- `config/types.md` going beyond expect.yml is justified: it showed the removed `sessionId` input.
- No `login`, `logout`, supervisor, orchestrator or executor in the operator docs changed here; the internals appear only in `.agents/memory`.
- Followup sharing is documented as the contract says, ahead of the `followup` group shipping; this is consistent with the parent requirements.

## After landing

The per-preset table in `author/agents.md` now reads "Yes, verified" for all six presets, and the `opencode` row names the 2.x export command (`e2e44aab`, `8581d91e`; evidence in `preset-sessions/resume-results.md`).
