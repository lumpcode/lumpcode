import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readProcessStartId, UNKNOWN_START_ID } from '../processStartId';
import { createFileQueue, parseRunningFileName, type FileQueue, type ProcessOwner } from './main';

type Job = { id: string; payload: string };
type JobResult = { status: 'done' | 'cancelled' | 'orphaned' };

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '42' };
const startIdSupported = process.platform === 'linux' || process.platform === 'darwin';

describe('createFileQueue', () => {
    let queueDir: string;
    let queue: FileQueue<Job, JobResult>;
    let self: ProcessOwner;

    beforeEach(async () => {
        queueDir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-queue-'));
        queue = createFileQueue<Job, JobResult>({ queueDir });
        self = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
    });

    afterEach(async () => {
        await fs.rm(queueDir, { recursive: true, force: true });
    });

    const files = (folder: string) => fs.readdir(path.join(queueDir, folder)).then((names) => names.sort());
    const readJson = async (folder: string, name: string) =>
        JSON.parse(await fs.readFile(path.join(queueDir, folder, name), 'utf8')) as Job & { result?: JobResult };
    const writeRaw = async (folder: string, name: string, data: unknown) => {
        await fs.mkdir(path.join(queueDir, folder), { recursive: true });
        await fs.writeFile(path.join(queueDir, folder, name), JSON.stringify(data));
    };
    const job = (id: string): Job => ({ id, payload: `p-${id}` });

    it('round trips enqueue, claim, complete and list', async () => {
        await queue.enqueue(job('a'));
        expect(await files('queued')).toEqual(['a.json']);
        expect((await queue.list('queued')).map((e) => e.item)).toEqual([job('a')]);

        expect(await queue.claim('a', self)).toBe(true);
        expect(await files('queued')).toEqual([]);
        expect(await files('running')).toEqual([`a.${self.pid}.${self.startId}.json`]);
        expect(await queue.list('running')).toEqual([{ item: job('a'), owner: self }]);

        await queue.complete('a', { status: 'done' });
        expect(await files('running')).toEqual([]);
        expect(await queue.list('done')).toEqual([{ item: { ...job('a'), result: { status: 'done' } } }]);
    });

    it('leaves no temp file behind', async () => {
        await queue.enqueue(job('a'));
        await queue.enqueueClaimed(job('b'), self);
        await queue.complete('b', { status: 'done' });
        const all = [...(await files('queued')), ...(await files('running')), ...(await files('done'))];
        expect(all.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('lets exactly one of two concurrent claims win', async () => {
        await queue.enqueue(job('a'));
        const other = createFileQueue<Job, JobResult>({ queueDir });
        const results = await Promise.all([queue.claim('a', self), other.claim('a', { pid: process.ppid, startId: '7' })]);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await files('running')).toHaveLength(1);
        expect(await files('queued')).toEqual([]);
    });

    it('returns false when claiming a missing or cancelled id', async () => {
        expect(await queue.claim('missing', self)).toBe(false);
        await queue.enqueue(job('a'));
        expect(await queue.cancelQueued('a', { status: 'cancelled' })).toBe(true);
        expect(await queue.claim('a', self)).toBe(false);
        expect(await queue.list('done')).toEqual([{ item: { ...job('a'), result: { status: 'cancelled' } } }]);
        expect(await queue.cancelQueued('a', { status: 'cancelled' })).toBe(false);
    });

    it('enqueueClaimed lands in running/ with its owner in the name', async () => {
        await queue.enqueueClaimed(job('lr-1'), self);
        expect(await files('queued')).toEqual([]);
        expect(await files('running')).toEqual([`lr-1.${self.pid}.${self.startId}.json`]);
    });

    it('update by the owner rewrites the whole running/ file', async () => {
        await queue.enqueueClaimed({ ...job('a'), extra: 'old' } as Job, self);
        await queue.update('a', self, { id: 'a', payload: 'new' });
        expect(await readJson('running', `a.${self.pid}.${self.startId}.json`)).toEqual({ id: 'a', payload: 'new' });
    });

    it('update by another owner fails and never creates a file', async () => {
        await queue.enqueueClaimed(job('a'), self);
        await expect(queue.update('a', DEAD, job('a'))).rejects.toThrow(/not running/);
        expect(await files('running')).toEqual([`a.${self.pid}.${self.startId}.json`]);
    });

    it('requeue moves a running job back to queued/', async () => {
        await queue.enqueue(job('a'));
        await queue.claim('a', self);
        await queue.requeue('a', job('a'));
        expect(await files('running')).toEqual([]);
        expect(await files('queued')).toEqual(['a.json']);
    });

    it('rejects invalid ids and start ids', async () => {
        await expect(queue.enqueue(job('a.b'))).rejects.toThrow(/invalid id/);
        await expect(queue.enqueue(job('../x'))).rejects.toThrow(/invalid id/);
        await expect(queue.enqueue(job(''))).rejects.toThrow(/invalid id/);
        await expect(queue.claim('a', { pid: 1, startId: '1.2' })).rejects.toThrow(/invalid start id/);
        await expect(queue.enqueueClaimed(job('a'), { pid: 0, startId: '1' })).rejects.toThrow(/invalid pid/);
    });

    it('splits running/ names on their last two dots, after an optional .orphan', () => {
        expect(parseRunningFileName('cron-g-20261213T100000Z.123.456.json')).toEqual({
            id: 'cron-g-20261213T100000Z',
            pid: 123,
            startId: '456',
            orphan: false,
        });
        expect(parseRunningFileName('le-a.123.456.orphan.json')).toEqual({ id: 'le-a', pid: 123, startId: '456', orphan: true });
        expect(parseRunningFileName('a.json')).toBeUndefined();
        expect(parseRunningFileName('.a.1.2.json.abc.tmp')).toBeUndefined();
        expect(parseRunningFileName('a.x.2.json')).toBeUndefined();
    });

    describe('crash windows', () => {
        const runningDead = (id: string) => `${id}.${DEAD.pid}.${DEAD.startId}.json`;
        const policy = vi.fn(async () => ({ requeue: true }) as const);

        beforeEach(() => policy.mockClear());

        it('requeue crash (queued/ and running/ both present): queued wins', async () => {
            await writeRaw('queued', 'a.json', job('a'));
            await writeRaw('running', runningDead('a'), job('a'));
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await files('running')).toEqual([]);
            expect(await files('queued')).toEqual(['a.json']);
            expect(await files('done')).toEqual([]);
        });

        it('complete crash (done/ and running/ both present): done wins', async () => {
            await writeRaw('done', 'a.json', { ...job('a'), result: { status: 'done' } });
            await writeRaw('running', runningDead('a'), job('a'));
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await files('running')).toEqual([]);
            expect(await files('queued')).toEqual([]);
            expect(await queue.list('done')).toEqual([{ item: { ...job('a'), result: { status: 'done' } } }]);
        });

        it('cancel crash (done/ without result): stays done, never claimable or requeued', async () => {
            await writeRaw('done', 'a.json', job('a'));
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await queue.claim('a', self)).toBe(false);
            expect(await files('queued')).toEqual([]);
            expect(await queue.list('done')).toEqual([{ item: job('a') }]);
        });

        it('complete crash before done/ was written: the orphan goes to the policy', async () => {
            await writeRaw('running', runningDead('a'), job('a'));
            await queue.recoverOrphans(async () => ({ result: { status: 'orphaned' } }));
            expect(await files('running')).toEqual([]);
            expect(await queue.list('done')).toEqual([{ item: { ...job('a'), result: { status: 'orphaned' } } }]);
        });
    });

    describe('recoverOrphans', () => {
        it('passes a dead owner to the policy and requeues', async () => {
            await queue.enqueue(job('a'));
            await queue.claim('a', DEAD);
            const policy = vi.fn(async () => ({ requeue: true }) as const);
            await queue.recoverOrphans(policy);
            expect(policy).toHaveBeenCalledWith(job('a'), DEAD, { cancelRequested: false });
            expect(await files('running')).toEqual([]);
            expect(await files('queued')).toEqual(['a.json']);
            expect(await queue.claim('a', self)).toBe(true);
        });

        it('a cancel requested before the owner died reaches the policy', async () => {
            await queue.enqueue(job('a'));
            await queue.claim('a', DEAD);
            await queue.requestCancel('a');
            const policy = vi.fn(async (_item: Job, _owner: ProcessOwner, info: { cancelRequested: boolean }) => ({ result: { status: info.cancelRequested ? 'cancelled' : 'orphaned' } as JobResult }));
            await queue.recoverOrphans(policy);
            expect((await queue.list('done'))[0]!.item.result).toEqual({ status: 'cancelled' });
        });

        it.runIf(startIdSupported)('treats a live pid with another start id as an orphan', async () => {
            const reused: ProcessOwner = { pid: process.ppid, startId: '1' };
            await queue.enqueueClaimed(job('a'), reused);
            const policy = vi.fn(async () => ({ result: { status: 'orphaned' } as JobResult }));
            await queue.recoverOrphans(policy);
            expect(policy).toHaveBeenCalledWith(job('a'), reused, { cancelRequested: false });
            expect(await queue.list('done')).toEqual([{ item: { ...job('a'), result: { status: 'orphaned' } } }]);
        });

        it("leaves a live owner's running/ file untouched", async () => {
            await queue.enqueueClaimed(job('mine'), self);
            const parentStartId = await readProcessStartId(process.ppid);
            if (parentStartId !== undefined) {
                await queue.enqueueClaimed(job('parent'), { pid: process.ppid, startId: parentStartId });
            }
            const policy = vi.fn(async () => ({ requeue: true }) as const);
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await files('running')).toHaveLength(parentStartId === undefined ? 1 : 2);
        });

        it('leaves a live owner recorded with an unknown start id untouched', async () => {
            // An owner whose start id could not be read when it wrote its file (ps timed out).
            await queue.enqueueClaimed(job('parent'), { pid: process.ppid, startId: UNKNOWN_START_ID });
            const policy = vi.fn(async () => ({ requeue: true }) as const);
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await files('running')).toEqual([`parent.${process.ppid}.${UNKNOWN_START_ID}.json`]);
        });

        it.runIf(startIdSupported)('recovers a live pid whose start id no longer matches (pid reused)', async () => {
            await queue.enqueueClaimed(job('reused'), { pid: process.ppid, startId: '1' });
            const policy = vi.fn(async () => ({ requeue: true }) as const);
            await queue.recoverOrphans(policy);
            expect(policy).toHaveBeenCalledOnce();
        });

        it('two recoverers on the same orphan: one handles it, the other tolerates it', async () => {
            await queue.enqueueClaimed(job('a'), DEAD);
            const other = createFileQueue<Job, JobResult>({ queueDir });
            const policyA = vi.fn(async () => ({ result: { status: 'orphaned' } as JobResult }));
            const policyB = vi.fn(async () => ({ result: { status: 'orphaned' } as JobResult }));
            await Promise.all([queue.recoverOrphans(policyA), other.recoverOrphans(policyB)]);
            expect(policyA.mock.calls.length + policyB.mock.calls.length).toBe(1);
            expect(await files('running')).toEqual([]);
            expect(await files('done')).toEqual(['a.json']);
        });

        it('a second recoverer that finds done/ already written skips it', async () => {
            await queue.enqueueClaimed(job('a'), DEAD);
            // The first recoverer wrote done/ and died before unlinking its adopted file.
            await writeRaw('done', 'a.json', { ...job('a'), result: { status: 'orphaned' } });
            await writeRaw('running', `a.${DEAD.pid}.7.json`, job('a'));
            const policy = vi.fn(async () => ({ result: { status: 'done' } as JobResult }));
            await queue.recoverOrphans(policy);
            expect(policy).not.toHaveBeenCalled();
            expect(await files('running')).toEqual([]);
            expect((await readJson('done', 'a.json')).result).toEqual({ status: 'orphaned' });
        });

        it('two concurrent requeue recoveries never leave the job both queued and running', async () => {
            for (let i = 0; i < 20; i++) {
                await queue.enqueueClaimed(job(`j${i}`), DEAD);
            }
            const other = createFileQueue<Job, JobResult>({ queueDir });
            const policy = vi.fn(async () => ({ requeue: true }) as const);
            await Promise.all([queue.recoverOrphans(policy), other.recoverOrphans(policy)]);
            expect(policy).toHaveBeenCalledTimes(20);
            expect(await files('running')).toEqual([]);
            expect(await files('queued')).toHaveLength(20);
        });

        it('puts the orphan back when the policy throws', async () => {
            await queue.enqueueClaimed(job('a'), DEAD);
            await expect(
                queue.recoverOrphans(async () => {
                    throw new Error('boom');
                }),
            ).rejects.toThrow('boom');
            expect(await files('running')).toEqual([`a.${DEAD.pid}.${DEAD.startId}.json`]);
        });

        it('a recoverer killed after adopting leaves an orphan the next recoverer resolves', async () => {
            // Adopted by a recoverer that then died: its own (dead) owner is in the name.
            await writeRaw('running', `a.${DEAD.pid}.99.json`, job('a'));
            await queue.recoverOrphans(async () => ({ requeue: true }));
            expect(await files('queued')).toEqual(['a.json']);
            expect(await files('running')).toEqual([]);
        });
    });

    it('watch fires on a new file and stops when closed', async () => {
        const watcher = createFileQueue<Job, JobResult>({ queueDir, watchIntervalMs: 60_000 });
        const onChange = vi.fn();
        const stop = watcher.watch(onChange);
        try {
            // On macOS, fs.watch can miss a change made right as it starts (the periodic re-read
            // covers that), and can lag under a loaded test run.
            await new Promise((resolve) => setTimeout(resolve, 500));
            onChange.mockClear();
            await queue.enqueue(job('a'));
            await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 10_000 });
        } finally {
            stop();
        }
    }, 15_000);

    it('watch re-reads periodically', async () => {
        const watcher = createFileQueue<Job, JobResult>({ queueDir, watchIntervalMs: 20 });
        const onChange = vi.fn();
        const stop = watcher.watch(onChange);
        try {
            await vi.waitFor(() => expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 2_000 });
        } finally {
            stop();
        }
    });
});
