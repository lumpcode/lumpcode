import * as fs from 'node:fs/promises';

import { nodeErrnoCode, type Logger, type SessionId, type SessionLifespan } from '@lumpcode/core';

import { acquireSessionRegistryLock } from '../workerLocks';
import { sessionRegistryPath } from '../workerPaths';
import { writeJsonFile } from '../writeJsonFile';

/** One agent session Lumpcode created: a resource to free, not a status. */
export type SessionRecord = {
    /** The agent's session id: the record's key. */
    sessionId: SessionId;
    lump: string;
    context: string;
    /** undefined: anonymous. */
    name?: string;
    /** Preset tag or command name. An inline function or module records its commandName. */
    command: string;
    /** true when the command was a tag (a preset or a .lumpcode/commands module), so a later process can load it. */
    loadable: boolean;
    /** The workspace path the session was created in. */
    cwd: string;
    /** Where `finished` is read for the context. */
    baseBranch: string;
    /** The branch the run loaded the lump and its project commands from. */
    discoveryBranch: string;
    lifespan: SessionLifespan;
    /** 'context' only. */
    maxIdleDays?: number;
    /** The process running the session's scope. */
    owner: { pid: number; startId: string };
    /** ISO. 'context': written when a prompt starts. 'ephemeral': written once at creation. */
    lastUsedAt: string;
};

export type SessionRegistryFile = { version: 1; sessions: SessionRecord[] };

export type SessionRegistry = {
    /** false when the file has a newer version: nothing is written. */
    readonly writable: boolean;
    list(filter?: { lump?: string; context?: string; name?: string; lifespan?: SessionLifespan }): Promise<SessionRecord[]>;
    /** Adds the record. A 'context' record removes and returns any 'context' record with the same (lump, context, name); an ephemeral one replaces nothing. */
    put(record: SessionRecord): Promise<SessionRecord | undefined>;
    /** Updates fields of the record with this sessionId; false when there is none. */
    update(sessionId: SessionId, patch: Partial<Pick<SessionRecord, 'owner' | 'lastUsedAt' | 'maxIdleDays'>>): Promise<boolean>;
    /** Removes the matching records under the lock and returns them; the caller deletes the data. */
    take(predicate: (record: SessionRecord) => boolean): Promise<SessionRecord[]>;
};

const KNOWN_VERSION = 1;

/** The file as read: unknown top-level fields and unknown record fields are kept on rewrite. */
type ReadFile = { extra: Record<string, unknown>; version: number; sessions: SessionRecord[] };

function isRecord(value: unknown): value is SessionRecord {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    return typeof record.sessionId === 'string'
        && typeof record.lump === 'string'
        && typeof record.context === 'string'
        && typeof record.command === 'string'
        && typeof record.lifespan === 'string';
}

function sameContextKey(a: SessionRecord, b: SessionRecord): boolean {
    return a.lifespan === 'context' && b.lifespan === 'context'
        && a.lump === b.lump && a.context === b.context && a.name === b.name;
}

export function openSessionRegistry(input: {
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
}): SessionRegistry {
    const { logger } = input;
    const filePath = sessionRegistryPath(input);
    let writable = true;
    let newerVersionWarned = false;

    async function readRegistry(): Promise<ReadFile> {
        let raw: string;
        try {
            raw = await fs.readFile(filePath, 'utf8');
        } catch (error) {
            if (nodeErrnoCode(error) === 'ENOENT') return { extra: {}, version: KNOWN_VERSION, sessions: [] };
            throw error;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = undefined;
        }
        const file = parsed as { version?: unknown; sessions?: unknown } | undefined;
        // A newer version may change the shape: never rename it, read what can be parsed.
        const newer = typeof file === 'object' && file !== null && typeof file.version === 'number' && file.version > KNOWN_VERSION;
        if (!newer && (typeof file !== 'object' || file === null || typeof file.version !== 'number' || !Array.isArray(file.sessions))) {
            const brokenPath = `${filePath}.broken`;
            await fs.rename(filePath, brokenPath).catch(() => undefined);
            logger.warn(`The session registry ${filePath} could not be read; moved it to ${brokenPath} and started an empty one.`);
            return { extra: {}, version: KNOWN_VERSION, sessions: [] };
        }
        const { version, sessions: rawSessions, ...extra } = file as { version: number; sessions: unknown };
        const sessions = Array.isArray(rawSessions) ? rawSessions : [];
        if (version > KNOWN_VERSION) {
            writable = false;
            if (!newerVersionWarned) {
                newerVersionWarned = true;
                logger.warn(
                    `The session registry ${filePath} has version ${version}, newer than this CLI knows (${KNOWN_VERSION}): `
                    + 'sessions run without being recorded. Upgrade lumpcode.',
                );
            }
        }
        return { extra, version, sessions: sessions.filter(isRecord) };
    }

    /** Read, change and write under the lock. `change` returns whether to write. */
    async function modify<T>(change: (file: ReadFile) => { write: boolean; result: T }): Promise<T> {
        const lock = await acquireSessionRegistryLock({ ...input, mode: 'wait' });
        if (!lock.success) throw new Error(lock.data.message);
        try {
            const file = await readRegistry();
            const { write, result } = change(file);
            if (write && writable) {
                const written = await writeJsonFile({
                    filePath,
                    data: { ...file.extra, version: file.version, sessions: file.sessions },
                    pretty: true,
                    trailingNewline: true,
                    mkdir: true,
                });
                if (!written.success) throw new Error(written.data);
            }
            return result;
        } finally {
            await lock.data();
        }
    }

    return {
        get writable() {
            return writable;
        },
        // Under the lock too: a read that finds a broken file renames it, and an unlocked rename
        // could move away the valid file a concurrent writer just wrote.
        list(filter = {}) {
            return modify(({ sessions }) => ({ write: false, result: sessions.filter((record) =>
                (filter.lump === undefined || record.lump === filter.lump)
                && (filter.context === undefined || record.context === filter.context)
                && (filter.name === undefined || record.name === filter.name)
                && (filter.lifespan === undefined || record.lifespan === filter.lifespan)) }));
        },
        put(record) {
            return modify((file) => {
                if (!writable) return { write: false, result: undefined };
                const replaced = file.sessions.find((existing) => sameContextKey(existing, record));
                file.sessions = file.sessions.filter((existing) =>
                    existing !== replaced && existing.sessionId !== record.sessionId);
                file.sessions.push(record);
                return { write: true, result: replaced };
            });
        },
        update(sessionId, patch) {
            return modify((file) => {
                const index = file.sessions.findIndex((record) => record.sessionId === sessionId);
                if (index < 0 || !writable) return { write: false, result: false };
                file.sessions[index] = { ...file.sessions[index]!, ...patch };
                return { write: true, result: true };
            });
        },
        take(predicate) {
            return modify((file) => {
                if (!writable) return { write: false, result: [] };
                const taken = file.sessions.filter(predicate);
                if (taken.length === 0) return { write: false, result: [] };
                file.sessions = file.sessions.filter((record) => !taken.includes(record));
                return { write: true, result: taken };
            });
        },
    };
}
