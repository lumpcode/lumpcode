# Types: Lump sessions

The shared interfaces of the `lump-sessions` group. Decisions are in `requirements.md` (cited as **D<n>**). A ticket may add private helpers; it does not change these shapes without updating this file in the same change.

## Core: `packages/core/src/types/Agent.ts`

```ts
/** D1. 'global' is reserved for keep/global-agent-sessions. */
export type SessionLifespan = 'ephemeral' | 'context';

/** Get or create by name (D3). */
interface NamedSessionOptions<Options extends JsonObject> extends PromptOptions<Options> {
    /** Unique per (lump, context). 'default' is the agent.prompt() session. */
    name: string;
    /** Used when the session is created. Default 'ephemeral'. Another value than an existing session's fails. */
    lifespan?: SessionLifespan;
    /** 'context' only. Default 30. On a resumed session, replaces the recorded value. */
    maxIdleDays?: number;
    /** Delete any existing session with this name first (D4). */
    fresh?: boolean;
}

/** A new ephemeral session on every call (D2). */
interface AnonymousSessionOptions<Options extends JsonObject> extends PromptOptions<Options> {
    name?: undefined;
    lifespan?: never;
    maxIdleDays?: never;
    fresh?: never;
}

export type SessionOptions<Options extends JsonObject = JsonObject> =
    | NamedSessionOptions<Options>
    | AnonymousSessionOptions<Options>;

export interface AgentSession<Options extends JsonObject = JsonObject> {
    /** Preset tag, or the command function's commandName. */
    readonly command: string;
    /** The agent's own id, from createSession (D17): readable, never an input. A getter: a context handle whose session was deleted continues in a new one (D6). */
    readonly sessionId: SessionId;
    /** undefined: anonymous. */
    readonly name: string | undefined;
    readonly lifespan: SessionLifespan;
    /** true: a session recorded by an earlier scope was picked up (D3, D5). */
    readonly resumed: boolean;
    /** Throws when the context name now belongs to a newer session, or after delete() (D6). */
    prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>;
    /** Deletes the session now: record and agent data (D15). */
    delete(): Promise<void>;
}

export interface CreateAgentInput<V extends LumpVariables = LumpVariables> {
    // ...existing fields: context, lumpVariables, projectRoot, workspacePath, runAgentCall
    /**
     * Registers a callback run once when the agent's scope ends. Core ends a workflow's scope
     * after the workflow settles (return, throw, abort, timeout), before commit and push;
     * followup defines its own scopes. Errors are logged, never fail the context (D10).
     */
    onScopeEnd(callback: () => Promise<void>): void;
}
```

`Agent.session` overloads keep their command forms; only `SessionOptions` changes. The invalid mixes above are type errors, and `createCliAgent` also rejects them at runtime (an untyped value), as it rejects an empty `name` and a `maxIdleDays` that is not a positive number or is given with `'ephemeral'`.

## CLI: command module exports, `packages/apps/cli/src/types/AgentCommandModule.ts`

```ts
export type SessionRefInput = {
    sessionId: SessionId;
    /** The workspace the session was created in (agents store sessions per cwd). */
    workspacePath: string;
};

export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
    command: AgentCommandFn<Options>;
    createSession?: (input: { lumpVariables: LumpVariables; model?: string; workspacePath: string }) => Promise<SessionId>;
    /** True only when the session can be resumed. Absent: never resumed (D16). */
    sessionExists?: (input: SessionRefInput) => Promise<boolean>;
    /** Deletes the agent's own data for the session; an unknown id resolves. Absent: data left, logged (D14). */
    deleteSession?: (input: SessionRefInput) => Promise<void>;
    presentOutput?: PresentOutputFnFactory<Options>;
}
```

The module loader (`loadCommandModule` in `jsConfigToRunLumpInput`, `preparedFrom` in `createCliAgent`) copies `sessionExists` and `deleteSession` with the other exports.

## CLI: the registry, `packages/apps/cli/src/utils/sessionRegistry/`

File: `~/.lumpcode/workers/<project>/sessions.json` (`sessionRegistryPath` in `utils/workerPaths`). Lock: `locks/sessions/` (`acquireSessionRegistryLock` in `utils/workerLocks`, wait mode, a leaf lock).

```ts
export type SessionRecord = {
    /** The agent's session id: the record's key. */
    sessionId: SessionId;
    lump: string;
    context: string;
    /** undefined: anonymous. */
    name?: string;
    /** Preset tag or command name. An inline function or module records its commandName. */
    command: string;
    /** true when the command was a tag (a preset or a .lumpcode/commands module), so a later process can load it (D13). */
    loadable: boolean;
    /** The workspace path the session was created in (D5). */
    cwd: string;
    /** Where `finished` is read for the context (D12). */
    baseBranch: string;
    /** The branch the run loaded the lump and its project commands from (D13). */
    discoveryBranch: string;
    lifespan: SessionLifespan;
    /** 'context' only. */
    maxIdleDays?: number;
    /** The process running the session's scope (liveness: `isOwnerProcessLive`, D9). */
    owner: { pid: number; startId: string };
    /** ISO. 'context': written when a prompt starts. 'ephemeral': written once at creation. */
    lastUsedAt: string;
};

export type SessionRegistryFile = { version: 1; sessions: SessionRecord[] };

export type SessionRegistry = {
    /** false when the file has a newer version (D8): nothing is written. */
    readonly writable: boolean;
    list(filter?: { lump?: string; context?: string; name?: string; lifespan?: SessionLifespan }): Promise<SessionRecord[]>;
    /** Adds the record. A 'context' record removes and returns any 'context' record with the same (lump, context, name) (D3); an ephemeral one replaces nothing. */
    put(record: SessionRecord): Promise<SessionRecord | undefined>;
    /** Updates fields of the record with this sessionId; false when there is none. */
    update(sessionId: SessionId, patch: Partial<Pick<SessionRecord, 'owner' | 'lastUsedAt' | 'maxIdleDays'>>): Promise<boolean>;
    /** Removes the matching records under the lock and returns them; the caller deletes the data. */
    take(predicate: (record: SessionRecord) => boolean): Promise<SessionRecord[]>;
};

export function openSessionRegistry(input: { globalConfigFolderPath: string; projectName: string; logger: Logger }): SessionRegistry;
```

## CLI: deletion, `packages/apps/cli/src/utils/deleteSessionData/`

`deleteSessionData` is built by `named-sessions`; `loadSessionCommandModule` and `spawnSessionDeletion` by `session-sweep`.

```ts
/** D13: where a record's command module is loaded from outside its scope. */
export function loadSessionCommandModule(input: {
    record: SessionRecord;
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
}): Promise<AgentCommandModule | undefined>;

/** D14: calls deleteSession per record; never throws. */
export function deleteSessionData(input: {
    records: SessionRecord[];
    loadCommandModule: (record: SessionRecord) => Promise<AgentCommandModule | undefined>;
    logger: Logger;
}): Promise<{ deleted: SessionRecord[]; leftData: SessionRecord[] }>;

/** Starts the deletion child without waiting (internal entry `session-deletion`, input: the records). */
export function spawnSessionDeletion(input: {
    records: SessionRecord[];
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
}): void;
```

`createCliAgent` (scope end, replace, `delete()`) calls `deleteSessionData` with the modules it already loaded.

## CLI: the sweep, `packages/apps/cli/src/utils/sweepSessions/`

```ts
export type SweepReason = 'ownerDead' | 'idle' | 'contextFinished';

/** D12: takes the records, spawns the deletion child, returns. Never throws, never loads user code. */
export function sweepSessions(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
    now?: Date;
}): Promise<{ taken: Array<{ record: SessionRecord; reason: SweepReason }> }>;
```

## CLI: commands

```text
lumpcode session-list   [--lump <lump>] [--context <context>] [--json]
lumpcode session-delete --lump <lump> [--context <context>] [--name <name>]
```

`session-list --json` prints `SessionRecord[]` plus `ownerLive: boolean` and `idleDays: number` per record. `session-delete` exits 0 with or without a match.
