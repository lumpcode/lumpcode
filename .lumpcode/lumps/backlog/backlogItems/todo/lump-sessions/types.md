# Types: Lump sessions

The shared interfaces of the `lump-sessions` group. Decisions are in `requirements.md` (cited as **D<n>**). A ticket may add private helpers; it does not change these shapes without updating this file in the same change.

## Core: `packages/core/src/types/Agent.ts`

```ts
/** Kept beyond the workflow (D10). `true`: 30 days idle. */
export type SessionKeep = true | { maxIdleDays: number };

/** Named sessions: reuse, keep, resume (D1). */
interface NamedSessionOptions<Options extends JsonObject> extends PromptOptions<Options> {
    /** Unique per (lump, context). 'default' is the agent.prompt() session. */
    name: string;
    /** Default: not kept (deleted when the workflow settles, D8). */
    keep?: SessionKeep;
    /** Default false. The kept session for this name if it can be resumed, else a new one (D5). */
    resume?: boolean;
    sessionId?: never;
}

/** Anonymous: a new session on every call, deleted when the workflow settles. */
interface AnonymousSessionOptions<Options extends JsonObject> extends PromptOptions<Options> {
    name?: undefined;
    keep?: never;
    resume?: never;
    /** The agent's real session id: not recorded, never deleted (D16). Omitted: a new session. */
    sessionId?: SessionId;
}

export type SessionOptions<Options extends JsonObject = JsonObject> =
    | NamedSessionOptions<Options>
    | AnonymousSessionOptions<Options>;

export interface AgentSession<Options extends JsonObject = JsonObject> {
    /** Preset tag, or the command function's commandName. */
    readonly command: string;
    readonly sessionId: SessionId;
    /** undefined: anonymous. */
    readonly name: string | undefined;
    /** true: an existing kept session was resumed. false: created by this call. */
    readonly resumed: boolean;
    prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>;
    /** Deletes the session now: record and agent data, kept or not (D14). */
    delete(): Promise<void>;
}

export interface CreateAgentInput<V extends LumpVariables = LumpVariables> {
    // ...existing fields: context, lumpVariables, projectRoot, workspacePath, runAgentCall
    lumpName: string;
    /** The context's work branch. */
    branchName: string;
    /** Where `finished` is read for this context. */
    baseBranch: string;
    /**
     * Registers a callback core runs once after the workflow settles (return, throw, abort,
     * timeout), before commit and push. Errors are logged, never fail the context (D8).
     */
    onWorkflowEnd(callback: () => Promise<void>): void;
}
```

`Agent.session` overloads keep their command forms; only `SessionOptions` changes. `keep` and `resume` without `name`, or `name` with `sessionId`, are type errors, and the CLI also rejects them at runtime (plain JavaScript lumps).

## CLI: command module exports, `packages/apps/cli/src/types/AgentCommandModule.ts`

```ts
export type SessionRefInput = {
    sessionId: SessionId;
    /** The workspace the session was created in (agents store sessions per cwd, D7). */
    workspacePath: string;
};

export interface AgentCommandModule<Options extends JsonObject = JsonObject> {
    command: AgentCommandFn<Options>;
    createSession?: (input: { lumpVariables: LumpVariables; model?: string; workspacePath: string }) => Promise<SessionId>;
    /** True when the session can be resumed. Absent: never resumed (resumed: false). */
    sessionExists?: (input: SessionRefInput) => Promise<boolean>;
    /** Deletes the agent's own data for the session. Absent: the data stays, a warning is logged (D13). */
    deleteSession?: (input: SessionRefInput) => Promise<void>;
    presentOutput?: PresentOutputFnFactory<Options>;
}
```

## CLI: the registry, `packages/apps/cli/src/utils/sessionRegistry/`

File: `~/.lumpcode/workers/<project>/sessions.json` (`sessionRegistryPath` in `utils/workerPaths`). Lock: `locks/sessions/` (`acquireSessionRegistryLock` in `utils/workerLocks`, wait mode, a leaf lock).

```ts
export type SessionRecord = {
    /** Random, stable: the record's own key (anonymous sessions have no name). */
    id: string;
    lump: string;
    context: string;
    /** undefined: anonymous. */
    name?: string;
    /** Preset tag or command name; resolved through the same loader as createCliAgent. */
    command: string;
    sessionId: SessionId;
    /** The workspace path the session was created in. */
    cwd: string;
    branch: string;
    baseBranch: string;
    /** undefined: not kept. */
    keep?: { maxIdleDays: number };
    /** The process that runs the workflow (liveness: `isOwnerProcessLive`). */
    owner: { pid: number; startId: string };
    createdAt: string;   // ISO
    lastUsedAt: string;  // ISO, written when a prompt starts and when it ends (D11)
};

export type SessionRegistryFile = { version: 1; sessions: SessionRecord[] };

export type SessionRegistry = {
    list(filter?: { lump?: string; context?: string; name?: string }): Promise<SessionRecord[]>;
    /** Adds the record; removes and returns an older one with the same (lump, context, name) (D4). */
    put(record: SessionRecord): Promise<SessionRecord | undefined>;
    touch(id: string, at: Date): Promise<void>;
    /** Removes the matching records under the lock and returns them; the caller deletes the data. */
    take(predicate: (record: SessionRecord) => boolean): Promise<SessionRecord[]>;
};

export function openSessionRegistry(input: { globalConfigFolderPath: string; projectName: string }): SessionRegistry;

/**
 * The one deletion path (createCliAgent, workflow end, sweep, session-delete): calls the
 * command module's deleteSession for each record taken; a missing export or a failure logs
 * one warning and moves on (D13).
 */
export function deleteSessionData(input: {
    records: SessionRecord[];
    loadCommandModule: (command: string) => Promise<AgentCommandModule | undefined>;
    logger: Logger;
}): Promise<{ deleted: SessionRecord[]; leftData: SessionRecord[] }>;
```

## CLI: the sweep, `packages/apps/cli/src/utils/sweepSessions/`

```ts
export type SweepReason = 'ownerDead' | 'idle' | 'contextFinished';

export function sweepSessions(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
    now?: Date;
}): Promise<{ deleted: Array<{ record: SessionRecord; reason: SweepReason }> }>;
```

Rules (D9, D10, D12): not kept and owner dead → `ownerDead`; kept and `now - lastUsedAt > maxIdleDays` → `idle`; kept and `getContextStatus({ lumpName: lump, contextName: context, baseBranch })` is `finished` → `contextFinished`. Called by `runOrchestratorTick` and by the `run` command before planning.

## CLI: commands

```text
lumpcode session-list   [--lump <lump>] [--context <context>] [--json]
lumpcode session-delete --lump <lump> [--context <context>] [--name <name>]
```

`session-list --json` prints `SessionRecord[]` plus `ownerLive: boolean` and `idleDays: number` per record. `session-delete` exits 0 with or without a match.
