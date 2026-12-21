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
6. **`deleteSessionData({ records, loadCommandModule, logger })`** (`utils/deleteSessionData`, as `types.md`): per record, load its module through the injected loader and call `deleteSession({ sessionId, workspacePath: record.cwd })`. No module, no `deleteSession`, or a throw: one `logger.warn` naming lump, context, name (or `anonymous`), command, `sessionId` and "agent data left". Never throws. `session-sweep` adds the out-of-process loader; here `createCliAgent` passes the modules it already loaded.
7. **`createCliAgent`** (one instance per workflow; one scope):
   - The factory input gains `globalConfigFolderPath`, `projectName`, `lumpName`, `baseBranch` (the resolved one), `discoveryBranch` (the branch the run loaded the lump from) and `logger`; `jsConfigToRunLumpInput` passes them. The owner is `{ pid: process.pid, startId: await readOwnStartId() }`. A record stores `loadable: true` when the command was a tag (a preset or a `.lumpcode/commands` module), `false` for an inline function or module.
   - **Anonymous** `agent.session()`: a new ephemeral session per call, `put` once without a name.
   - **Named** (D3): one promise per name in this scope, so concurrent first calls share it. Resolution:
     1. **Open in this scope** (in memory): the same handle. Another explicit `lifespan`, or another explicit command, throws; `maxIdleDays` on a context session updates the record.
     2. **`fresh: true`**: take this scope's handle or the `'context'` record with this key, delete its data, then create (step 4).
     3. **A `'context'` record with this key** in the registry (ephemeral records are never looked up): another explicit `lifespan` throws. It is resumed when D5 holds: same `cwd`; the resolved command (explicit, else the lump's default) equal to the recorded one (another explicit command throws naming both; another default command replaces); `sessionExists` true. Resumed: `resumed: true`, owner updated, `maxIdleDays` updated when given. Not resumable: take it, delete its data, log one line with the reason (`other workspace path`, `other command`, `session not found by the agent`), then create.
     4. **Create** with the call's `lifespan` (default `'ephemeral'`) and `maxIdleDays` (default 30 for `'context'`), through the command's `createSession`, and `put` it (`discoveryBranch`, `baseBranch`, owner, `lastUsedAt` now).
   - **`agent.prompt()`** is `agent.session({ name: 'default' })`'s session (ephemeral unless opened otherwise).
   - **Before each prompt of a `'context'` handle** (D6): `update(sessionId, { lastUsedAt: now })`. `false` (no record): list the key. Another `sessionId` under the name: throw `Session "<name>" of <context> was replaced by a newer one.`. No record: create a new session through `createSession` (never reuse the old id), `put` it with the same name, lifespan and `maxIdleDays`, log `Session "<name>" of <context> was deleted; continuing in a new session.`, and run the prompt in it; `session.sessionId` (a getter) now returns the new id. Ephemeral handles skip all of this (their record is written once). A registry that is not writable skips all of it. After the handle's own `delete()`, `prompt()` throws `Session "<name>" was deleted.`.
   - **`session.delete()`**: take the record, delete its data, forget the name in this scope. A second `delete()` is a no-op.
   - **Scope end** (`onScopeEnd`): take this scope's ephemeral records (by `sessionId`) and delete their data with the modules already loaded. `'context'` sessions are left.
   - **No `sessionId` input** (D17): `SessionOptions.sessionId` leaves the core type and `createCliAgent` no longer reads it (never released: no removal message). The command-ownership map (`sessionOwners`, `claim`) is removed.
   - **Invalid mixes** from untyped code (`lifespan`, `maxIdleDays` or `fresh` without `name`; an empty `name`; `maxIdleDays` not a positive number, or with `'ephemeral'`): the call throws one message naming the rule. Every failure of `agent.session()` and of `prompt()` above is a throw, never a `Result`.
9. **Fakes updated**: every test that builds an `AgentSession` by hand (core, CLI, `@lumpcode/recipes` `featureBacklog/main.integration.test.ts`) gains `name`, `lifespan`, `resumed`, `delete`; `npm run check-types` passes.

## Non-goals

The sweep, the deletion child and `loadSessionCommandModule` (`session-sweep`); other presets (`preset-sessions`); commands (`session-commands`); docs (`docs`); followup scopes.

## Testing strategy

Integration with real files in `os.tmpdir()` (fake global folder, `CLAUDE_CONFIG_DIR`), a fake command module recording `sessionExists` / `deleteSession` calls, spawned child processes for concurrent registry writes. Core: `runContextList` tests for scope end on return, throw, abort and timeout, before the commit. Type tests in `cli-utils` for the option union and the coordinator pattern's calls. The cases are listed in `expect.yml`.

## Acceptance criteria

- Same name twice in a scope: one session; two anonymous calls: two; `agent.prompt()` and `agent.session({ name: 'default' })`: one.
- After a workflow returns, throws or aborts, its ephemeral records are gone and `deleteSession` was called for each, before the commit; its `'context'` records stay.
- A `'context'` session, then a new workflow in the same workspace path calling the name: same `sessionId`, `resumed: true`. Another path, `sessionExists` false, or `fresh: true`: a new session, the old one deleted. Another explicit command, or another `lifespan`: the call fails.
- A context handle whose record was taken continues in a new session (new id from `createSession`, recorded, logged) on its next prompt; a handle whose name now holds another `sessionId` throws.
- Two scopes of one context (two `createCliAgent` instances) both using `agent.prompt()` get two ephemeral `'default'` sessions, neither replacing the other.
- A recorded context session with another default command is replaced, with another explicit command the call throws.
- `sessionExists` of the loaded `claude-code` preset module (not a fake) answers true for a written jsonl.
- `session.delete()` removes the record and calls `deleteSession`; a module without `deleteSession` logs one warning.
- A registry with `version: 2` is never written; an unparsable one is renamed `.broken`.
- No test or fake still passes `sessionId`.
- `npm run check-types` passes, including the coordinator pattern's calls in a type test.
