# Requirements: Named sessions

| Field | Value |
| --- | --- |
| **Backlog** | `named-sessions` · priority **28** · ticket 1 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | — (first ticket; `lean-api` done) |
| **Packages** | `@lumpcode/core` (`Agent` types, `createWorkflowRuntime`, `runContextList`), `@lumpcode/cli` (registry, `createCliAgent`, module loader, `claude-code` preset), `cli-types`, `cli-utils` (type tests), `@lumpcode/recipes` (tests building a fake `AgentSession`) |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D1 to D11, D14 to D17) and [`../../types.md`](../../types.md) stay canonical; this file scopes the ticket. On a conflict, the parent wins. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

Sessions live in a map inside `createCliAgent` for one workflow and are never deleted. This ticket builds the registry and the whole in-process session lifecycle end to end on one preset, `claude-code`. The sweep and the deletion child (`session-sweep`), the other presets (`preset-sessions`) and the commands (`session-commands`) build on it.

## Goals

1. **Core types** exactly as `types.md`: `SessionLifespan`, the `SessionOptions` union, `AgentSession.name`, `.lifespan`, `.resumed`, `.delete()`, `CreateAgentInput.onScopeEnd`.
2. **Scope end in core.** `createWorkflowRuntime` gives `createAgent` an `onScopeEnd` registrar and exposes `endScope()`. `runContextList` awaits `runtime.endScope()` in a `finally` of `runWorkflow`, so it runs after a return, a throw, an abort and a timeout, before the commit (`gitAddCommitFn`) or the discard. Callbacks run once, in registration order; a throw is logged (`logger.warn`) and the next callback still runs; the context's outcome never changes.
3. **Core's default agent** (no host `createAgent`) applies D2 to D4 in memory: anonymous calls give new sessions, a name gives the same session in the workflow, `fresh` forgets the old one, `resumed` is always `false`, `delete()` forgets the session.
4. **The registry** (`utils/sessionRegistry`), as `types.md`: `openSessionRegistry` with `writable`, `list`, `put`, `update`, `take`, every read-modify-write under `acquireSessionRegistryLock` (`locks/sessions/`, wait mode), written atomically (temp file and rename), unknown fields kept. A missing file is empty. An unparsable file is renamed to `sessions.json.broken` (replacing an older one), logged once, and read as empty. A `version` above 1: `writable` is `false`, one warning, every write is a no-op, and reads return the records it can parse.
5. **The module loader keeps the new exports.** `loadCommandModule` in `jsConfigToRunLumpInput` and `preparedFrom` in `createCliAgent` copy `sessionExists` and `deleteSession` with `command`, `createSession` and `presentOutput`.
6. **`createCliAgent`** (one instance per workflow; one scope):
   - The factory input gains `globalConfigFolderPath`, `projectName`, `lumpName`, `baseBranch` (the resolved one) and `logger`; `jsConfigToRunLumpInput` passes them. The owner is `{ pid: process.pid, startId: await readOwnStartId() }`. A record stores `loadable: true` when the command was a tag (a preset or a `.lumpcode/commands` module), `false` for an inline function or module.
   - **Anonymous** `agent.session()`: a new session per call, `put` without a name, `lifespan: 'ephemeral'`.
   - **Named**: one promise per name in this scope, so concurrent first calls share it. The first call:
     1. `fresh: true`: take the record with this key, delete its data, then create.
     2. Else, a record with this key and `lifespan: 'context'` that meets D5 (same `cwd`; explicit command equal to the recorded one, else the call fails naming both; `sessionExists` true): resume it. `resumed: true`, owner updated, `maxIdleDays` updated when given. A `lifespan` given and different from the record's fails before anything changes.
     3. Else create with the call's `lifespan` (default `'ephemeral'`) and `maxIdleDays` (default 30 for `'context'`); `put` replaces any older record with the key, whose data is deleted; when that record was a `'context'` session that failed D5, one info line says why (`other workspace path` / `session not found by the agent`).
   - A later call with an open name returns the same handle; a different explicit command or `lifespan` fails; `maxIdleDays` updates the record.
   - **`agent.prompt()`** is `agent.session({ name: 'default' })`'s session.
   - **Before each prompt** (D6): `update(sessionId, { lastUsedAt: now })`. `false` (no record): list the key; another `sessionId` under the name fails with `Session "<name>" of <context> was replaced by a newer one.`; no record at all, `put` it again (same name, lifespan, `maxIdleDays`, this owner). Anonymous sessions re-record the same way. A registry that is not writable skips all of it. After the handle's own `delete()`, `prompt()` fails with `Session "<name>" was deleted.`.
   - **`session.delete()`**: take the record, delete its data, forget the name in this scope. A second `delete()` is a no-op.
   - **Scope end** (`onScopeEnd`): take this scope's ephemeral records (by `sessionId`) and delete their data with the modules already loaded. `'context'` sessions are left.
   - Deleting data here uses `deleteSessionData` semantics (D14): the record leaves first; no `deleteSession`, or a throw, gives one warning. Until `session-sweep` lands the util, a private helper with the same signature is fine; `session-sweep` moves it.
   - **No `sessionId` input** (D17): a call passing `sessionId` fails with `sessionId was removed: name the session instead (agent.session({ name })).`. The command-ownership map (`sessionOwners`, `claim`) is removed. `SessionOptions.sessionId` leaves the core type.
   - **Invalid mixes** from untyped code (`lifespan`, `maxIdleDays` or `fresh` without `name`; an empty `name`; `maxIdleDays` not a positive number, or with `'ephemeral'`): the call fails with one message naming the rule.
7. **`claude-code`** exports `sessionExists` (the existing `claudeCodeSessionExists`) and `deleteSession` (new `deleteClaudeCodeSession`: removes `<config dir>/projects/<folder>/<id>.jsonl` and a sibling `<id>/` folder in every project folder; nothing found is not an error).
8. **Fakes updated**: every test that builds an `AgentSession` by hand (core, CLI, `@lumpcode/recipes` `featureBacklog/main.integration.test.ts`) gains `name`, `lifespan`, `resumed`, `delete`; `npm run check-types` passes.

## Non-goals

The sweep, the deletion child and the loader for other processes (`session-sweep`); other presets (`preset-sessions`); commands (`session-commands`); docs (`docs`); followup scopes.

## Testing strategy

Integration with real files in `os.tmpdir()` (fake global folder, `CLAUDE_CONFIG_DIR`), a fake command module recording `sessionExists` / `deleteSession` calls, spawned child processes for concurrent registry writes. Core: `runContextList` tests for scope end on return, throw, abort and timeout, before the commit. Type tests in `cli-utils` for the option union and the coordinator pattern's calls. The cases are listed in `expect.yml`.

## Acceptance criteria

- Same name twice in a scope: one session; two anonymous calls: two; `agent.prompt()` and `agent.session({ name: 'default' })`: one.
- After a workflow returns, throws or aborts, its ephemeral records are gone and `deleteSession` was called for each, before the commit; its `'context'` records stay.
- A `'context'` session, then a new workflow in the same workspace path calling the name: same `sessionId`, `resumed: true`. Another path, `sessionExists` false, or `fresh: true`: a new session, the old one deleted. Another explicit command, or another `lifespan`: the call fails.
- A handle whose record was taken by a sweep records itself again on its next prompt; a handle whose name now holds another `sessionId` fails.
- `session.delete()` removes the record and calls `deleteSession`; a module without `deleteSession` logs one warning.
- A registry with `version: 2` is never written; an unparsable one is renamed `.broken`.
- `agent.session({ sessionId })` fails with the removal message; no test or fake still passes it.
- `npm run check-types` passes, including the coordinator pattern's calls in a type test.
