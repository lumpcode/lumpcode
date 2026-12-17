import { randomBytes } from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive, nodeErrnoCode } from '@lumpcode/core';

import { isOwnerProcessLive, readOwnStartId } from '../processStartId';
import { formatJsonFileContent } from '../writeJsonFile';

/** The process that owns a `running/` file, read from its name. */
export type ProcessOwner = { pid: number; startId: string };

export type QueueFolder = 'queued' | 'running' | 'done';

/** `orphan`: the process that claimed it died; the owner is the recoverer handling it (`recoverOrphans`). */
export type QueueListEntry<T, R> = { item: T & { result?: R }; owner?: ProcessOwner; orphan?: true };

/** `cancelRequested`: `requestCancel` was called for the item before its owner died. */
export type OrphanPolicy<T, R> = (item: T, owner: ProcessOwner, info: { cancelRequested: boolean }) => Promise<{ requeue: true } | { result: R }>;

/**
 * A crash-safe job queue on disk: `queued/<id>.json`, `running/<id>.<pid>.<startId>.json` (the
 * owner in the name), `done/<id>.json`. Every write is a temp file then a rename, and every
 * two-step move writes its target first, so a crash between the two steps leaves a state that
 * `recoverOrphans` resolves without losing or doubling a job.
 */
export type FileQueue<T extends { id: string }, R> = {
    enqueue(item: T): Promise<void>;
    /** Writes straight into `running/` under `owner` (`lumpcode run`); never ownerless. */
    enqueueClaimed(item: T, owner: ProcessOwner): Promise<void>;
    /** One rename `queued/` -> `running/`; false when taken or cancelled. */
    claim(id: string, owner: ProcessOwner): Promise<boolean>;
    /** Writes `queued/` first, then unlinks `running/` (a crash leaves both: queued wins). */
    requeue(id: string, item: T): Promise<void>;
    /** The owner only: rewrites its whole `running/` file. */
    update(id: string, owner: ProcessOwner, item: T): Promise<void>;
    /** Writes `done/` first, then unlinks `running/` (a crash leaves both: done wins). */
    complete(id: string, result: R): Promise<void>;
    /** Renames `queued/` -> `done/` first (no claim can follow), then writes the result. */
    cancelQueued(id: string, result: R): Promise<boolean>;
    list(folder: QueueFolder): Promise<Array<QueueListEntry<T, R>>>;
    /** `fs.watch` plus a periodic call; returns the function that stops watching. */
    watch(onChange: () => void): () => void;
    /** Resolves `running/` files whose owner is dead or has another start id. */
    recoverOrphans(policy: OrphanPolicy<T, R>): Promise<void>;
    /**
     * Records on disk that a running item is being cancelled, before its owner is killed, so
     * whichever process recovers the orphan knows it (`OrphanPolicy`'s `cancelRequested`).
     * Removed when the item finishes.
     */
    requestCancel(id: string): Promise<void>;
};

const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
const FOLDERS: readonly QueueFolder[] = ['queued', 'running', 'done'];
const DEFAULT_WATCH_INTERVAL_MS = 5_000;

/** Per queue folder, the recovery running in this process (see `recoverOrphans`). */
const recoveriesInProcess = new Map<string, Promise<void>>();

function assertSafeName(kind: string, value: string): void {
    if (!SAFE_NAME.test(value)) throw new Error(`FileQueue: invalid ${kind} "${value}" (allowed: [A-Za-z0-9_-])`);
}

function assertOwner(owner: ProcessOwner): void {
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) throw new Error(`FileQueue: invalid pid ${owner.pid}`);
    assertSafeName('start id', owner.startId);
}

const ORPHAN_SUFFIX = '.orphan';

function runningFileName(id: string, owner: ProcessOwner, orphan = false): string {
    return `${id}.${owner.pid}.${owner.startId}${orphan ? ORPHAN_SUFFIX : ''}.json`;
}

/**
 * Splits `<id>.<pid>.<startId>[.orphan].json` on its last dots; `undefined` for any other
 * file. `.orphan` marks an orphan adopted by a recoverer.
 */
export function parseRunningFileName(fileName: string): ({ id: string; orphan: boolean } & ProcessOwner) | undefined {
    if (fileName.startsWith('.') || !fileName.endsWith('.json')) return undefined;
    let base = fileName.slice(0, -'.json'.length);
    const orphan = base.endsWith(ORPHAN_SUFFIX);
    if (orphan) base = base.slice(0, -ORPHAN_SUFFIX.length);
    const last = base.lastIndexOf('.');
    const secondLast = base.lastIndexOf('.', last - 1);
    if (last < 0 || secondLast <= 0) return undefined;
    const id = base.slice(0, secondLast);
    const pidRaw = base.slice(secondLast + 1, last);
    const startId = base.slice(last + 1);
    if (!SAFE_NAME.test(id) || !/^\d+$/.test(pidRaw) || !SAFE_NAME.test(startId)) return undefined;
    return { id, pid: Number(pidRaw), startId, orphan };
}

function ignoreEnoent(error: unknown): void {
    if (nodeErrnoCode(error) !== 'ENOENT') throw error;
}

async function exists(filePath: string): Promise<boolean> {
    return fs.access(filePath).then(
        () => true,
        () => false,
    );
}

async function readJson<V>(filePath: string): Promise<V | undefined> {
    try {
        return JSON.parse(await fs.readFile(filePath, 'utf8')) as V;
    } catch (error) {
        if (error instanceof SyntaxError) return undefined;
        ignoreEnoent(error);
        return undefined;
    }
}

/** Temp file in the target's folder, then `rename` over the target. */
async function writeAtomic(filePath: string, data: unknown): Promise<void> {
    const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
        await fs.writeFile(tempPath, formatJsonFileContent({ data, pretty: true, trailingNewline: true }), 'utf8');
        await fs.rename(tempPath, filePath);
    } catch (error) {
        await fs.unlink(tempPath).catch(() => undefined);
        throw error;
    }
}

/** Like `writeAtomic` but never replaces an existing file (`link`); false when it already exists. */
async function createAtomic(filePath: string, data: unknown): Promise<boolean> {
    const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`);
    await fs.writeFile(tempPath, formatJsonFileContent({ data, pretty: true, trailingNewline: true }), 'utf8');
    try {
        await fs.link(tempPath, filePath);
        return true;
    } catch (error) {
        if (nodeErrnoCode(error) === 'EEXIST') return false;
        throw error;
    } finally {
        await fs.unlink(tempPath).catch(() => undefined);
    }
}

export function createFileQueue<T extends { id: string }, R>(input: {
    queueDir: string;
    /** Period of `watch`'s re-read. Default 5 s. */
    watchIntervalMs?: number;
}): FileQueue<T, R> {
    const { queueDir } = input;
    const dir = (folder: QueueFolder) => path.join(queueDir, folder);
    const queuedPath = (id: string) => path.join(dir('queued'), `${id}.json`);
    const donePath = (id: string) => path.join(dir('done'), `${id}.json`);
    const runningPath = (fileName: string) => path.join(dir('running'), fileName);
    const cancelRequestPath = (id: string) => path.join(queueDir, 'cancel-requested', id);

    let ready: Promise<void> | undefined;
    const ensureDirs = () =>
        (ready ??= Promise.all(FOLDERS.map((folder) => fs.mkdir(dir(folder), { recursive: true }))).then(() => undefined));

    async function runningFilesOf(id: string): Promise<string[]> {
        const fileNames = await fs.readdir(dir('running'));
        return fileNames.filter((fileName) => parseRunningFileName(fileName)?.id === id);
    }

    async function unlinkRunning(fileName: string): Promise<void> {
        await fs.unlink(runningPath(fileName)).catch(ignoreEnoent);
    }

    /** `done/` first (never replacing one another writer made), then the `running/` file. */
    async function finishRunning(fileName: string, item: T, result: R): Promise<void> {
        await createAtomic(donePath(item.id), { ...item, result });
        await unlinkRunning(fileName);
        await fs.unlink(cancelRequestPath(item.id)).catch(() => undefined);
    }

    return {
        async enqueue(item) {
            assertSafeName('id', item.id);
            await ensureDirs();
            await writeAtomic(queuedPath(item.id), item);
        },

        async enqueueClaimed(item, owner) {
            assertSafeName('id', item.id);
            assertOwner(owner);
            await ensureDirs();
            await writeAtomic(runningPath(runningFileName(item.id, owner)), item);
        },

        async claim(id, owner) {
            assertSafeName('id', id);
            assertOwner(owner);
            await ensureDirs();
            try {
                await fs.rename(queuedPath(id), runningPath(runningFileName(id, owner)));
                return true;
            } catch (error) {
                ignoreEnoent(error);
                return false;
            }
        },

        async requeue(id, item) {
            assertSafeName('id', id);
            await ensureDirs();
            // Read the names before writing queued/: a new claim made after it is never unlinked.
            const runningFiles = await runningFilesOf(id);
            await writeAtomic(queuedPath(id), { ...item, id });
            for (const fileName of runningFiles) await unlinkRunning(fileName);
        },

        async update(id, owner, item) {
            assertSafeName('id', id);
            assertOwner(owner);
            const filePath = runningPath(runningFileName(id, owner));
            if (!(await exists(filePath))) {
                throw new Error(`FileQueue: ${id} is not running under pid ${owner.pid} (${owner.startId})`);
            }
            await writeAtomic(filePath, { ...item, id });
        },

        async complete(id, result) {
            assertSafeName('id', id);
            await ensureDirs();
            const runningFiles = await runningFilesOf(id);
            if (runningFiles.length === 0) {
                if (await exists(donePath(id))) return;
                throw new Error(`FileQueue: ${id} is not running`);
            }
            for (const fileName of runningFiles) {
                const item = await readJson<T>(runningPath(fileName));
                if (item === undefined) continue;
                await finishRunning(fileName, item, result);
            }
        },

        async cancelQueued(id, result) {
            assertSafeName('id', id);
            await ensureDirs();
            try {
                await fs.rename(queuedPath(id), donePath(id));
            } catch (error) {
                ignoreEnoent(error);
                return false;
            }
            // A crash here leaves done/ without a result: cancelled, never claimable again.
            const item = await readJson<T>(donePath(id));
            if (item !== undefined) await writeAtomic(donePath(id), { ...item, result });
            return true;
        },

        async list(folder) {
            await ensureDirs();
            const entries: Array<QueueListEntry<T, R>> = [];
            for (const fileName of (await fs.readdir(dir(folder))).sort()) {
                if (fileName.startsWith('.') || !fileName.endsWith('.json')) continue;
                const parsed = folder === 'running' ? parseRunningFileName(fileName) : undefined;
                if (folder === 'running' && parsed === undefined) continue;
                const item = await readJson<T & { result?: R }>(path.join(dir(folder), fileName));
                if (item === undefined) continue;
                if (!parsed) {
                    entries.push({ item });
                    continue;
                }
                const owner = { pid: parsed.pid, startId: parsed.startId };
                entries.push(parsed.orphan ? { item, owner, orphan: true } : { item, owner });
            }
            return entries;
        },

        watch(onChange) {
            for (const folder of FOLDERS) fsSync.mkdirSync(dir(folder), { recursive: true });
            const watchers = FOLDERS.map((folder) => fsSync.watch(dir(folder), () => onChange()));
            for (const watcher of watchers) watcher.on('error', () => undefined);
            const timer = setInterval(onChange, input.watchIntervalMs ?? DEFAULT_WATCH_INTERVAL_MS);
            timer.unref();
            return () => {
                clearInterval(timer);
                for (const watcher of watchers) watcher.close();
            };
        },

        async requestCancel(id) {
            assertSafeName('id', id);
            await fs.mkdir(path.dirname(cancelRequestPath(id)), { recursive: true });
            await fs.writeFile(cancelRequestPath(id), '');
        },

        recoverOrphans(policy) {
            // Two recoverers in one process (the orchestrator's planner and dispatcher) adopt an
            // orphan under the same name, and on macOS both renames of one file can succeed: one
            // recovery at a time per queue folder in a process. Other processes adopt under other
            // names, so there the rename alone picks one.
            const key = path.resolve(input.queueDir);
            const previous = recoveriesInProcess.get(key) ?? Promise.resolve();
            const run = previous.then(() => recoverOrphansNow(policy));
            const settled = run.catch(() => undefined);
            recoveriesInProcess.set(key, settled);
            void settled.then(() => {
                if (recoveriesInProcess.get(key) === settled) recoveriesInProcess.delete(key);
            });
            return run;
        },
    };

    async function recoverOrphansNow(policy: OrphanPolicy<T, R>): Promise<void> {
        await ensureDirs();
        const recoverer: ProcessOwner = { pid: process.pid, startId: await readOwnStartId() };
        for (const fileName of await fs.readdir(dir('running'))) {
            const parsed = parseRunningFileName(fileName);
            if (!parsed) continue;
            const { id, pid, startId } = parsed;
            const owner = { pid, startId };
            if (await isOwnerProcessLive(owner)) continue;
            // A crash in complete (done/ written) or requeue (queued/ written): that copy wins.
            if ((await exists(donePath(id))) || (await exists(queuedPath(id)))) {
                await unlinkRunning(fileName);
                continue;
            }
            // Adopt the orphan in one rename, so exactly one concurrent recoverer handles it;
            // if this recoverer dies too, the file is an orphan again, never lost. Its name says it
            // is an orphan, so no reader takes the recoverer for the process that claimed it.
            const adopted = runningFileName(id, recoverer, true);
            try {
                await fs.rename(runningPath(fileName), runningPath(adopted));
            } catch (error) {
                ignoreEnoent(error);
                continue;
            }
            const item = await readJson<T>(runningPath(adopted));
            if (item === undefined) continue;
            let decision: Awaited<ReturnType<OrphanPolicy<T, R>>>;
            try {
                decision = await policy(item, owner, { cancelRequested: await exists(cancelRequestPath(id)) });
            } catch (error) {
                await fs.rename(runningPath(adopted), runningPath(fileName)).catch(() => undefined);
                throw error;
            }
            if ('requeue' in decision) {
                await writeAtomic(queuedPath(id), item);
                await unlinkRunning(adopted);
                await fs.unlink(cancelRequestPath(id)).catch(() => undefined);
            } else {
                await finishRunning(adopted, item, decision.result);
            }
        }
    }
}
