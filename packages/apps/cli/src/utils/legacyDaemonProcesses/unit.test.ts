import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { listLegacyDaemonProcesses } from './main';

describe('listLegacyDaemonProcesses', () => {
    let tmp: string | undefined;
    const children: ChildProcess[] = [];

    afterEach(async () => {
        for (const child of children.splice(0)) child.kill('SIGKILL');
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
        tmp = undefined;
    });

    async function pidFile(pid: number, writtenAt?: Date): Promise<string> {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-daemon-'));
        const filePath = path.join(tmp, 'daemons', 'proj.main.daemon.pid');
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, `${pid}\n`);
        if (writtenAt) await fs.utimes(filePath, writtenAt, writtenAt);
        return tmp;
    }

    function liveProcess(): ChildProcess {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        children.push(child);
        return child;
    }

    it('a live 0.11 daemon, started before it wrote its pid file, is listed with its pid', async () => {
        const daemon = liveProcess();
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const globalConfigFolderPath = await pidFile(daemon.pid!);

        const [legacy] = await listLegacyDaemonProcesses({ globalConfigFolderPath, projectName: 'proj' });

        expect(legacy).toMatchObject({ kind: 'daemon', name: 'proj.main', pid: daemon.pid });
    });

    it('a pid file whose pid was reused by a process started after the file was written names no live daemon', async () => {
        // The pid file is from before a reboot; its pid now belongs to an unrelated process.
        const unrelated = liveProcess();
        await new Promise((resolve) => setTimeout(resolve, 200));
        const globalConfigFolderPath = await pidFile(unrelated.pid!, new Date(Date.now() - 3_600_000));

        const [legacy] = await listLegacyDaemonProcesses({ globalConfigFolderPath, projectName: 'proj' });

        expect(legacy).toMatchObject({ kind: 'daemon', name: 'proj.main' });
        expect(legacy!.pid).toBeUndefined();
    });
});
