# Requirements: Named sessions

| Field | Value |
| --- | --- |
| **Backlog** | `named-sessions` · priority **28** · ticket 1 of `lump-sessions` |
| **Status** | Pending implementation |
| **Depends on** | — (first ticket; `lean-api` done) |
| **Packages** | `@lumpcode/core` (`Agent` types, `createWorkflowRuntime`, `runContextList`), `@lumpcode/cli` (registry, `createCliAgent`, `claude-code` preset), `cli-types`; `@lumpcode/recipes` unchanged |
| **Contract** | [`../../requirements.md`](../../requirements.md) (D1 to D11, D13 to D16) and [`../../types.md`](../../types.md) stay canonical; this file scopes the ticket. On a conflict, the parent wins. Files: [`expect.yml`](expect.yml) |

## Problem statement and motivation

Sessions live in a map inside `createCliAgent` for one workflow and are never deleted. This ticket builds the registry and the whole session lifecycle end to end on one preset, `claude-code`, so the other tickets only add presets, the sweep and the commands.

## Goals

1. **Core types** exactly as `types.md`: `SessionKeep`, the `SessionOptions` union (named or anonymous), `AgentSession.name`, `.resumed`, `.delete()`, and `CreateAgentInput.lumpName`, `.branchName`, `.baseBranch`, `.onWorkflowEnd`.
2. **The workflow-end hook.** `createWorkflowRuntime` gives `createAgent` an `onWorkflowEnd` registrar and exposes `runWorkflowEnd()`. `runContextList` awaits it once per context after the workflow settles (return, throw, abort, timeout) and before `settleWorkflow` commits or discards. Callbacks run in registration order; a throw is logged (`logger.warn`) and the next callback still runs; the context's outcome never changes. `branchName` is the branch `branchFn` gives the context; `baseBranch` the run's base branch.
3. **Core's default agent** (no host `createAgent`) follows D1 in memory: same name, same session; anonymous, new each call; `resumed: false` always; `keep` accepted and ignored; `delete()` forgets the session.
4. **The registry** (`utils/sessionRegistry`): `openSessionRegistry` with `list`, `put`, `touch`, `take` over `~/.lumpcode/workers/<project>/sessions.json` (`sessionRegistryPath`), every read-modify-write under `acquireSessionRegistryLock` (`locks/sessions/`, wait mode), written atomically (temp file and rename). A missing file is empty. An unparsable file is renamed to `sessions.json.broken` (replacing an older one), logged once, and read as empty. `version` other than 1: same as unparsable.
5. **`deleteSessionData`**: the one deletion path, called after records are taken and the lock released. It loads each record's command module through the same loader as `createCliAgent` (a tag or a `.lumpcode/commands/<name>` module). No module, no `deleteSession`, or a throw: one `logger.warn` naming lump, context, name (or `anonymous`), command, sessionId and "agent data left"; never throws.
6. **`createCliAgent`** (one instance per context workflow):
   - The factory input gains `globalConfigFolderPath`, `projectName` and `logger`; `jsConfigToRunLumpInput` passes them. The owner is `{ pid: process.pid, startId: await readOwnStartId() }`.
   - **Anonymous** `agent.session()`: a new session per call, `put` without a name.
   - **Named, no `resume`**: the first call in this workflow creates a session and `put`s it; the record it replaces (any older record with that key, kept or not) has its data deleted. Later calls with that name in this workflow return the same `AgentSession` (call options apply to the new handle's prompts; the record is unchanged).
   - **`resume: true`**: the first call in this workflow looks for a kept record with that key. Found, and an explicit command differs from the record's: fails with `Session "<name>" was created with <recorded>, not <asked>.`. Found, and the module's `sessionExists` resolves true: reuse its `sessionId`, `resumed: true`, the record's `owner` becomes this process, `keep` replaced when the call passes an object. Else (no record, no `sessionExists`, false): the old record, if any, is taken and its data deleted, and a new session is created with the call's `keep`, `resumed: false`.
   - **`keep`**: `true` stores `{ maxIdleDays: 30 }`; an object is stored as given (`maxIdleDays` must be a positive number, else the call fails).
   - **`agent.prompt()`** is `agent.session({ name: 'default' })`'s session (one promise, concurrent first prompts share it, as today).
   - **`lastUsedAt`**: `touch` before the agent call and after it settles. A failed `touch` is logged and never fails the prompt.
   - **`session.delete()`**: takes the record, deletes its data, and forgets the name in this workflow (the next call creates a new one). A second `delete()` is a no-op.
   - **Workflow end** (`onWorkflowEnd`): takes this workflow's records that are not kept and deletes their data.
   - **Raw `sessionId`**: not recorded, never deleted; the command-ownership check stays.
   - **Invalid mixes** (from untyped code): `keep` or `resume` without `name`, `name` with `sessionId`, an empty `name`: the call fails with one message naming the rule.
7. **`claude-code`** exports `sessionExists` (the existing `claudeCodeSessionExists`) and `deleteSession` (new `deleteClaudeCodeSession`: removes `<config dir>/projects/<folder>/<id>.jsonl` and a sibling `<id>/` folder in every project folder; nothing found is not an error).

## Non-goals

Other presets (`preset-sessions`), the sweep (`session-sweep`), commands (`session-commands`), docs (`docs`).

## Testing strategy

Integration with real files in `os.tmpdir()` (fake global folder, `CLAUDE_CONFIG_DIR`), a fake command module recording `sessionExists` / `deleteSession` calls, spawned child processes for concurrent registry writes. Core: `runContextList` tests for the hook on return, throw, abort and timeout, ordered before the commit. Type tests in `cli-utils` for the option union and the coordinator pattern's calls. The cases are listed in `expect.yml`.

## Acceptance criteria

- Same name twice in a workflow: one session; two anonymous calls: two; `agent.prompt()` and `agent.session({ name: 'default' })`: one.
- After a workflow returns, throws or aborts, its non-kept records are gone and `deleteSession` was called for each, before the commit.
- `keep: true`, then a new workflow with `resume: true` and the same name: same `sessionId`, `resumed: true`; without `keep`: `resumed: false`; with another explicit command: the call fails.
- Same name without `resume` in a new workflow: a new session, the old kept one deleted.
- `session.delete()` removes the record and calls `deleteSession`; a module without `deleteSession` logs one warning.
- `npm run check-types` passes with the coordinator pattern's calls in a type test.
