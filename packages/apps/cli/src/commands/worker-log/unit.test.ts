import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDaemonCommandTestProject } from '../../testing';
import { removeTempTestDirs } from '../../utils';
import { workerLogFilePath } from '../../utils/workerPaths';
import { command } from './main';

const LOG = [
    '2026-12-16T10:00:00.000Z [supervisor] INFO started (pid 10)',
    '2026-12-16T10:00:01.000Z [orchestrator:tick] INFO group global due: wrote cron-global-20261216T100000Z-0',
    '2026-12-16T10:00:02.000Z [orchestrator:planner] INFO cron-global-20261216T100000Z-0 planned le-aaaa000000000001',
    '2026-12-16T10:00:03.000Z [orchestrator:dispatcher] INFO le-aaaa000000000001 claimed by pid 42',
    '2026-12-16T10:00:04.000Z [executor le-aaaa000000000001] INFO pushed lump/alpha/aaaa0000',
    '2026-12-16T10:00:05.000Z [executor le-bbbb000000000002] INFO pushed lump/beta/bbbb0000',
    '2026-12-16T10:00:06.000Z [orchestrators] INFO not an orchestrator line',
];

describe('worker-log command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    const projectName = 'worker-log-project';

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createDaemonCommandTestProject({ prefix: 'lump-worker-log-', projectName }));
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    const logPath = () => workerLogFilePath({ globalConfigFolderPath, projectName });
    async function writeLog() {
        await fs.mkdir(path.dirname(logPath()), { recursive: true });
        await fs.writeFile(logPath(), `${LOG.join('\n')}\n`, 'utf-8');
    }
    const workerLog = (options: Record<string, unknown>, extra: { spawnFn?: typeof nodeSpawn; write?: (text: string) => void } = {}) =>
        command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, ...extra })({ options, arguments: {} });

    it('--noFollow --lines prints the last lines and exits', async () => {
        await writeLog();
        const result = await workerLog({ noFollow: true, lines: 2 });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(LOG.slice(-2));
    });

    it('--process orchestrator keeps every orchestrator:* line and nothing else', async () => {
        await writeLog();
        const result = await workerLog({ noFollow: true, lines: 0, process: 'orchestrator' });
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(LOG.slice(1, 4));
    });

    it('--process executor keeps every executor\'s lines; --process supervisor the supervisor\'s', async () => {
        await writeLog();
        const executors = await workerLog({ noFollow: true, lines: 0, process: 'executor' });
        if (!executors.success) throw new Error('unreachable');
        expect(executors.data.messages).toEqual(LOG.slice(4, 6));
        const supervisor = await workerLog({ noFollow: true, lines: 0, process: 'supervisor' });
        if (!supervisor.success) throw new Error('unreachable');
        expect(supervisor.data.messages).toEqual([LOG[0]]);
    });

    it('--execution keeps the lines quoting the id, whatever their process', async () => {
        await writeLog();
        const result = await workerLog({ noFollow: true, lines: 0, execution: 'le-aaaa000000000001' });
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(LOG.slice(2, 5));
        const both = await workerLog({ noFollow: true, lines: 0, execution: 'le-aaaa000000000001', process: 'executor' });
        if (!both.success) throw new Error('unreachable');
        expect(both.data.messages).toEqual([LOG[4]]);
    });

    it('--json carries the log path and the lines', async () => {
        await writeLog();
        const result = await workerLog({ noFollow: true, lines: 1, json: true });
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data).toEqual({ logFilePath: logPath(), lines: [LOG[6]] });
    });

    it('follows by default, with the filter applied to followed lines', async () => {
        await writeLog();
        const written: string[] = [];
        const spawnFn = vi.fn(() => {
            const stdout = new EventEmitter() as EventEmitter & { setEncoding: () => void };
            stdout.setEncoding = () => undefined;
            const child = new EventEmitter() as ReturnType<typeof nodeSpawn>;
            Object.assign(child, { stdout, stderr: null, kill: vi.fn() });
            queueMicrotask(() => {
                stdout.emit('data', '2026-12-16T10:01:00.000Z [supervisor] INFO pass\n2026-12-16T10:01:01.000Z [orchestrator:tick] INFO tick\n');
                child.emit('close', 0, null);
            });
            return child;
        }) as unknown as typeof nodeSpawn;

        const result = await workerLog({ process: 'supervisor', lines: 5 }, { spawnFn, write: (text) => written.push(text) });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toEqual(['Stopped following the worker log.']);
        expect(spawnFn).toHaveBeenCalledOnce();
        expect(written.join('')).toBe(`${LOG[0]}\n2026-12-16T10:01:00.000Z [supervisor] INFO pass\n`);
    });

    it('a missing log says the worker never ran and how to start it', async () => {
        const result = await workerLog({ noFollow: true });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('No worker log');
        expect(result.data.messages[0]).toContain('lumpcode start');
    });
});
