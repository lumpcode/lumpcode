import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import { acquireSessionRegistryLock } from '../workerLocks';
import { sessionRegistryPath } from '../workerPaths';
import { openSessionRegistry, type SessionRecord } from './main';

const execFileAsync = promisify(execFile);
const workerPath = fileURLToPath(new URL('./testing/registryPutWorker.ts', import.meta.url));

function resolveViteNodeCli(): string | undefined {
    try {
        const require = createRequire(import.meta.url);
        return path.join(path.dirname(require.resolve('vite-node/package.json')), 'vite-node.mjs');
    } catch {
        return undefined;
    }
}
const viteNodeCli = resolveViteNodeCli();

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
    return {
        sessionId: 's-1',
        lump: 'lump',
        context: 'ctx',
        name: 'writer',
        command: 'claude-code',
        loadable: true,
        cwd: '/workspace',
        baseBranch: 'main',
        discoveryBranch: 'main',
        lifespan: 'context',
        maxIdleDays: 30,
        owner: { pid: 1, startId: 'x' },
        lastUsedAt: '2026-12-20T10:00:00.000Z',
        ...overrides,
    };
}

describe('openSessionRegistry', () => {
    let globalConfigFolderPath: string;
    let warnings: string[];
    let logger: Logger;
    const projectName = 'proj';

    beforeEach(async () => {
        globalConfigFolderPath = await fs.mkdtemp(path.join(os.tmpdir(), 'session-registry-'));
        warnings = [];
        logger = {
            error: () => {},
            warn: (message: string) => { warnings.push(message); },
            info: () => {},
            verbose: () => {},
            child: () => logger,
        };
    });

    afterEach(async () => {
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
    });

    function open() {
        return openSessionRegistry({ globalConfigFolderPath, projectName, logger });
    }

    function filePath(): string {
        return sessionRegistryPath({ globalConfigFolderPath, projectName });
    }

    async function writeRaw(content: string): Promise<void> {
        await fs.mkdir(path.dirname(filePath()), { recursive: true });
        await fs.writeFile(filePath(), content);
    }

    it('reads a missing file as empty, then lists what was put, by filter', async () => {
        const registry = open();
        expect(await registry.list()).toEqual([]);

        await registry.put(record());
        await registry.put(record({ sessionId: 's-2', name: undefined, lifespan: 'ephemeral', maxIdleDays: undefined }));

        expect((await registry.list()).map((r) => r.sessionId)).toEqual(['s-1', 's-2']);
        expect((await registry.list({ lifespan: 'context' })).map((r) => r.sessionId)).toEqual(['s-1']);
        expect(await registry.list({ name: 'writer', context: 'other' })).toEqual([]);
        expect(JSON.parse(await fs.readFile(filePath(), 'utf8'))).toMatchObject({ version: 1 });
    });

    it('returns the replaced context record of the same key; an ephemeral one replaces nothing', async () => {
        const registry = open();
        expect(await registry.put(record())).toBeUndefined();

        expect(await registry.put(record({ sessionId: 's-2' }))).toMatchObject({ sessionId: 's-1' });
        expect(await registry.put(record({ sessionId: 's-3', lifespan: 'ephemeral' }))).toBeUndefined();

        expect((await registry.list()).map((r) => r.sessionId)).toEqual(['s-2', 's-3']);
    });

    it('updates a record, and returns false without one', async () => {
        const registry = open();
        await registry.put(record());

        expect(await registry.update('s-1', { lastUsedAt: '2026-12-21T00:00:00.000Z', maxIdleDays: 7 })).toBe(true);
        expect(await registry.update('missing', { lastUsedAt: 'x' })).toBe(false);

        expect((await registry.list())[0]).toMatchObject({ lastUsedAt: '2026-12-21T00:00:00.000Z', maxIdleDays: 7 });
    });

    it('takes the matching records out and returns them', async () => {
        const registry = open();
        await registry.put(record());
        await registry.put(record({ sessionId: 's-2', lifespan: 'ephemeral' }));

        const taken = await registry.take((r) => r.lifespan === 'ephemeral');

        expect(taken.map((r) => r.sessionId)).toEqual(['s-2']);
        expect((await registry.list()).map((r) => r.sessionId)).toEqual(['s-1']);
        expect(await registry.take(() => false)).toEqual([]);
    });

    it.skipIf(viteNodeCli === undefined)('loses no record when two processes put at once', async () => {
        const runs = ['a', 'b'].map((prefix) => execFileAsync(
            process.execPath,
            [viteNodeCli!, workerPath, globalConfigFolderPath, projectName, prefix, '8'],
            { timeout: 90_000 },
        ));
        await Promise.all(runs);

        const ids = (await open().list()).map((r) => r.sessionId).sort();
        expect(ids).toHaveLength(16);
        expect(ids).toEqual([...Array.from({ length: 8 }, (_, i) => `a-${i}`), ...Array.from({ length: 8 }, (_, i) => `b-${i}`)].sort());
    }, 120_000);

    it('moves an unparsable file to sessions.json.broken, replacing an older one, and reads it as empty', async () => {
        await writeRaw('{"version": 1, "sessions": [');
        await fs.writeFile(`${filePath()}.broken`, 'older');
        const registry = open();

        expect(await registry.list()).toEqual([]);
        expect(await fs.readFile(`${filePath()}.broken`, 'utf8')).toBe('{"version": 1, "sessions": [');
        expect(warnings).toEqual([expect.stringContaining('sessions.json.broken')]);

        await registry.put(record());
        expect((await registry.list()).map((r) => r.sessionId)).toEqual(['s-1']);
    });

    it('renames a broken file only under the lock, so it never moves away a file a writer just replaced', async () => {
        await writeRaw('{"version": 1, "sessions": [');
        const lock = await acquireSessionRegistryLock({ globalConfigFolderPath, projectName, mode: 'wait' });
        if (!lock.success) throw new Error(lock.data.message);
        const listing = open().list();
        await new Promise((resolve) => setTimeout(resolve, 300));
        // The lock holder repairs the file meanwhile, as a concurrent writer would.
        await writeRaw(JSON.stringify({ version: 1, sessions: [record()] }));
        await lock.data();

        expect((await listing).map((r) => r.sessionId)).toEqual(['s-1']);
        await expect(fs.access(`${filePath()}.broken`)).rejects.toThrow();
        expect(warnings).toEqual([]);
    });

    it('never renames a newer version whose shape it does not know', async () => {
        const content = JSON.stringify({ version: 2, sessions: { byId: {} } });
        await writeRaw(content);
        const registry = open();

        expect(await registry.list()).toEqual([]);
        expect(registry.writable).toBe(false);
        expect(await fs.readFile(filePath(), 'utf8')).toBe(content);
        await expect(fs.access(`${filePath()}.broken`)).rejects.toThrow();
    });

    it('never writes a newer version, warns once, and still reads the records it can parse', async () => {
        const content = `${JSON.stringify({ version: 2, sessions: [record(), { sessionId: 7 }] })}\n`;
        await writeRaw(content);
        const registry = open();

        expect((await registry.list()).map((r) => r.sessionId)).toEqual(['s-1']);
        expect(registry.writable).toBe(false);
        expect(await registry.put(record({ sessionId: 's-2' }))).toBeUndefined();
        expect(await registry.update('s-1', { lastUsedAt: 'x' })).toBe(false);
        expect(await registry.take(() => true)).toEqual([]);

        expect(await fs.readFile(filePath(), 'utf8')).toBe(content);
        expect(warnings).toHaveLength(1);
    });

    it('keeps unknown fields of the file and of its records on a rewrite', async () => {
        await writeRaw(JSON.stringify({ version: 1, note: 'kept', sessions: [{ ...record(), future: { a: 1 } }] }));
        const registry = open();

        await registry.update('s-1', { lastUsedAt: '2026-12-21T00:00:00.000Z' });
        await registry.put(record({ sessionId: 's-2', lifespan: 'ephemeral' }));

        const file = JSON.parse(await fs.readFile(filePath(), 'utf8'));
        expect(file.note).toBe('kept');
        expect(file.sessions[0]).toMatchObject({ sessionId: 's-1', future: { a: 1 }, lastUsedAt: '2026-12-21T00:00:00.000Z' });
    });
});
