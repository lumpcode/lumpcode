import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkerCommandTestProject } from '../../testing';
import { fixtureLumpExecution } from '../../testing/workerQueueFixtures';
import { createTempTestDirs, openExecutionQueue, removeTempTestDirs } from '../../utils';
import { command as transcriptCommand } from './main';

describe('transcript command', () => {
    let projectRoot: string;
    let localConfigFolderPath: string;
    let globalConfigFolderPath: string;
    const projectName = 'transcript-project';

    beforeEach(async () => {
        ({ projectRoot, localConfigFolderPath, globalConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-transcript-cmd-', projectName }));
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    const queue = () => openExecutionQueue({ globalConfigFolderPath, projectName });
    const transcript = (options: Record<string, unknown>, spawnFn?: typeof nodeSpawn) =>
        transcriptCommand.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, ...(spawnFn ? { spawnFn } : {}) })({ options, arguments: {} });

    async function writeTranscript(input: { lumpName?: string; discoveryBranch?: string; lumpExecutionId: string; content?: string }) {
        const filePath = path.join(projectRoot, '.lumpcode', 'lumps', input.lumpName ?? 'alpha', 'transcripts', ...(input.discoveryBranch ?? 'main').split('/'), `${input.lumpExecutionId}.log`);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, input.content ?? '--- header\nline two\n', 'utf-8');
        return filePath;
    }

    /** A finished LumpExecution in done/ with its result. */
    async function doneLumpExecution(id: string, input: { createdAt: string; lumpName?: string; status?: 'pushed' | 'failed' | 'cancelled' }) {
        const item = { ...fixtureLumpExecution(id, { worker: true, createdAt: input.createdAt, ...(input.lumpName ? { lumpName: input.lumpName } : {}) }) };
        await queue().enqueueClaimed(item, { pid: process.pid, startId: 'x' });
        await queue().complete(id, { status: input.status ?? 'pushed', finishedAt: input.createdAt });
    }

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-transcript-cmd-bad-', remote: false });
        try {
            const result = await transcriptCommand.handlerMaker({ ...dirs })({ options: { lumpName: 'alpha' }, arguments: {} });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('asks for --execution, --lumpName or --list', async () => {
        const result = await transcript({});
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('--execution');
    });

    it('--execution opens that LumpExecution\'s transcript, by full id or unique prefix', async () => {
        await doneLumpExecution('le-first0000000000', { createdAt: '2026-12-16T10:00:00.000Z' });
        await doneLumpExecution('le-second000000000', { createdAt: '2026-12-16T11:00:00.000Z' });
        const filePath = await writeTranscript({ lumpExecutionId: 'le-first0000000000', discoveryBranch: 'feature/x', content: 'first transcript\n' });
        await writeTranscript({ lumpExecutionId: 'le-second000000000', content: 'second transcript\n' });

        const result = await transcript({ execution: 'le-first', noFollow: true, json: true });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(['first transcript']);
        expect(result.data.data).toEqual({ lumpExecutionId: 'le-first0000000000', lumpName: 'alpha', discoveryBranch: 'main', filePath, lines: ['first transcript'] });
    });

    it('an ambiguous prefix fails naming the matches', async () => {
        await doneLumpExecution('le-same0000000001', { createdAt: '2026-12-16T10:00:00.000Z' });
        await doneLumpExecution('le-same0000000002', { createdAt: '2026-12-16T11:00:00.000Z' });
        const result = await transcript({ execution: 'le-same', noFollow: true });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('le-same0000000001, le-same0000000002');
    });

    it('defaults to the latest LumpExecution of --lumpName, following it', async () => {
        await doneLumpExecution('le-older000000000', { createdAt: '2026-12-16T10:00:00.000Z' });
        await doneLumpExecution('le-newer000000000', { createdAt: '2026-12-16T11:00:00.000Z' });
        await doneLumpExecution('le-otherlump00000', { createdAt: '2026-12-16T12:00:00.000Z', lumpName: 'beta' });
        await queue().enqueue(fixtureLumpExecution('le-notyet00000000', { worker: true, createdAt: '2026-12-16T13:00:00.000Z' }));
        await writeTranscript({ lumpExecutionId: 'le-older000000000' });
        const newer = await writeTranscript({ lumpExecutionId: 'le-newer000000000' });
        const spawnFn = vi.fn((command: string, args: readonly string[]) => {
            expect(command).toBe('tail');
            expect(args).toEqual(['-n', '10', '-f', newer]);
            const child = new EventEmitter() as ReturnType<typeof nodeSpawn>;
            Object.assign(child, { stdout: null, stderr: null, kill: vi.fn() });
            queueMicrotask(() => child.emit('close', 0, null));
            return child;
        }) as unknown as typeof nodeSpawn;

        const result = await transcript({ lumpName: 'alpha' }, spawnFn);

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(['Stopped following the transcript.']);
        expect(spawnFn).toHaveBeenCalledOnce();
    });

    it('--list lists LumpExecutions with lump, contexts, branch and result, oldest first', async () => {
        await doneLumpExecution('le-pushed00000000', { createdAt: '2026-12-16T10:00:00.000Z' });
        await doneLumpExecution('le-failed00000000', { createdAt: '2026-12-16T11:00:00.000Z', status: 'failed' });
        await queue().enqueue(fixtureLumpExecution('le-queued00000000', { worker: true, createdAt: '2026-12-16T12:00:00.000Z' }));
        await writeTranscript({ lumpExecutionId: 'le-pushed00000000' });

        const result = await transcript({ list: true, json: true });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const rows = (result.data.data as { lumpExecutions: Array<Record<string, unknown>> }).lumpExecutions;
        expect(rows.map((row) => [row.lumpExecutionId, row.result])).toEqual([
            ['le-pushed00000000', 'pushed'],
            ['le-failed00000000', 'failed'],
            ['le-queued00000000', 'queued'],
        ]);
        expect(rows[0]).toMatchObject({ lumpName: 'alpha', contextNames: ['ctx-le-pushed00000000'], discoveryBranch: 'main', branch: 'lump/alpha/pushed00' });
        expect(result.data.messages[0]).toBe('le-pushed00000000  alpha (ctx-le-pushed00000000)  main -> lump/alpha/pushed00  pushed');
        expect(result.data.messages[1]).toContain('(no transcript)');
    });

    it('with writeTranscripts false: says no transcript was written', async () => {
        await doneLumpExecution('le-silent00000000', { createdAt: '2026-12-16T10:00:00.000Z' });
        const result = await transcript({ execution: 'le-silent00000000', noFollow: true });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('No transcript was written for LumpExecution le-silent00000000');
        expect(result.data.messages[0]).toContain('writeTranscripts is false');
    });

    it('--json requires --noFollow when printing, and --list refuses --execution', async () => {
        const json = await transcript({ lumpName: 'alpha', json: true });
        expect(json.success).toBe(false);
        const list = await transcript({ list: true, execution: 'le-x' });
        expect(list.success).toBe(false);
    });
});
