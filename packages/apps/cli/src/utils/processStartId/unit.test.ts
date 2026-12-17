import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { isOwnerProcessLive, readOwnStartId, readProcessStartId, UNKNOWN_START_ID } from './main';

const supported = process.platform === 'linux' || process.platform === 'darwin';

describe('readProcessStartId', () => {
    it.runIf(supported)('returns the same id for the same live process', async () => {
        const first = await readProcessStartId(process.pid);
        expect(first).toMatch(/^\d+$/);
        await expect(readProcessStartId(process.pid)).resolves.toBe(first);
    });

    it.runIf(supported)('returns a different id for a process started later', async () => {
        const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)']);
        const first = sleeper();
        // macOS start ids have one-second resolution.
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        const second = sleeper();
        try {
            const firstId = await readProcessStartId(first.pid!);
            const secondId = await readProcessStartId(second.pid!);
            expect(firstId).toMatch(/^\d+$/);
            expect(secondId).toMatch(/^\d+$/);
            expect(secondId).not.toBe(firstId);
        } finally {
            first.kill('SIGKILL');
            second.kill('SIGKILL');
        }
    });

    it('returns undefined for a pid that is not running', async () => {
        await expect(readProcessStartId(999_999_999)).resolves.toBeUndefined();
    });
});

describe('isOwnerProcessLive', () => {
    const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)']);

    it('treats a live pid recorded with an unknown start id as live', async () => {
        const child = sleeper();
        try {
            await expect(isOwnerProcessLive({ pid: child.pid!, startId: UNKNOWN_START_ID })).resolves.toBe(true);
        } finally {
            child.kill('SIGKILL');
        }
    });

    it.runIf(supported)('treats a live pid with its own start id as live and another start id as dead', async () => {
        const child = sleeper();
        try {
            const startId = await readProcessStartId(child.pid!);
            await expect(isOwnerProcessLive({ pid: child.pid!, startId: startId! })).resolves.toBe(true);
            await expect(isOwnerProcessLive({ pid: child.pid!, startId: '1' })).resolves.toBe(false);
        } finally {
            child.kill('SIGKILL');
        }
    });

    it('treats a pid that is not running as dead, whatever its start id', async () => {
        await expect(isOwnerProcessLive({ pid: 999_999_999, startId: UNKNOWN_START_ID })).resolves.toBe(false);
    });

    it('names this process the same way on every read', async () => {
        const first = await readOwnStartId();
        await expect(readOwnStartId()).resolves.toBe(first);
        await expect(isOwnerProcessLive({ pid: process.pid, startId: first })).resolves.toBe(true);
    });
});
