import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import { DAEMON_IDLE_STOP_WAIT_MS } from '../../consts';
import { daemonsDirPath } from '../daemonsDirPath';
import { readDaemonPidIfAlive } from '../readDaemonPidIfAlive';
import { stopSupervisor } from '../stopDaemon';
import { supervisorLogPath, supervisorMetaPath, supervisorPidPath } from '../supervisorPaths';
import { unlinkBestEffort } from '../unlinkBestEffort';

/** A 0.11 process of this project (a start-daemon or the per-project supervisor), live or dead, with its files. */
export type LegacyDaemonProcess = {
    kind: 'daemon' | 'supervisor';
    /** The daemon file base (`<project>.<daemonId>`, or `<project>` for the oldest global daemon); `supervisor` for the supervisor. */
    name: string;
    pidFilePath: string;
    metaFilePath: string;
    /** Every file it left: pid, meta, log, desired. */
    files: string[];
    /** Set while its pid is alive. */
    pid?: number;
};

type LegacyInput = { globalConfigFolderPath: string; projectName: string };

const DAEMON_FILE = /^(.+)\.daemon\.(pid|meta\.json|log|desired\.json)$/;

/**
 * The 0.11 files of a project (decision 17), live or stale: daemons under
 * `<globalConfigFolderPath>/daemons/<project>.*` and the supervisor's
 * `<globalConfigFolderPath>/supervisor/<project>.{pid,meta.json,log}`. `pid` is set while alive.
 */
export async function listLegacyDaemonProcesses(input: LegacyInput): Promise<LegacyDaemonProcess[]> {
    const { globalConfigFolderPath, projectName } = input;
    const daemonsDir = daemonsDirPath({ globalConfigFolderPath });
    const bases = new Map<string, string[]>();
    for (const fileName of await fs.readdir(daemonsDir).catch(() => [] as string[])) {
        const match = DAEMON_FILE.exec(fileName);
        if (!match) continue;
        const base = match[1]!;
        // `<project>` alone (the oldest global daemon) or `<project>.<daemonId>`, ids without dots.
        if (base !== projectName && !(base.startsWith(`${projectName}.`) && !base.slice(projectName.length + 1).includes('.'))) continue;
        bases.set(base, [...(bases.get(base) ?? []), path.join(daemonsDir, fileName)]);
    }
    const processes: LegacyDaemonProcess[] = [];
    for (const [base, files] of [...bases].sort(([a], [b]) => a.localeCompare(b))) {
        processes.push({
            kind: 'daemon',
            name: base,
            pidFilePath: path.join(daemonsDir, `${base}.daemon.pid`),
            metaFilePath: path.join(daemonsDir, `${base}.daemon.meta.json`),
            files: files.sort(),
        });
    }
    const supervisorFiles = [
        supervisorPidPath({ globalConfigFolderPath, projectName }),
        supervisorMetaPath({ globalConfigFolderPath, projectName }),
        supervisorLogPath({ globalConfigFolderPath, projectName }),
    ];
    const existing = [];
    for (const filePath of supervisorFiles) {
        if (await fs.stat(filePath).then(() => true, () => false)) existing.push(filePath);
    }
    if (existing.length > 0) {
        processes.push({ kind: 'supervisor', name: 'supervisor', pidFilePath: supervisorFiles[0]!, metaFilePath: supervisorFiles[1]!, files: existing });
    }
    for (const legacy of processes) {
        const alive = await readDaemonPidIfAlive(legacy.pidFilePath);
        if (alive.success && alive.data.status === 'alive') legacy.pid = alive.data.pid;
    }
    return processes;
}

/** A line naming a live 0.11 process, for `start`'s refusal and `stop`'s report. */
export function legacyProcessLabel(legacy: LegacyDaemonProcess): string {
    return legacy.kind === 'supervisor' ? `0.11 supervisor (pid ${legacy.pid})` : `0.11 daemon "${legacy.name}" (pid ${legacy.pid})`;
}

/** Removes the files of the project's dead 0.11 processes; live ones are left alone. Returns the removed paths. */
export async function removeStaleLegacyDaemonFiles(input: LegacyInput & { logger?: Logger }): Promise<string[]> {
    const removed: string[] = [];
    for (const legacy of await listLegacyDaemonProcesses(input)) {
        if (legacy.pid !== undefined) continue;
        await unlinkBestEffort(legacy.files);
        removed.push(...legacy.files);
    }
    if (removed.length > 0) input.logger?.info(`removed stale 0.11 files: ${removed.join(', ')}`);
    return removed;
}

/**
 * `stop`: SIGTERMs every live 0.11 process of the project with the 0.11 wait (`stopSupervisor`,
 * pid and meta files only), SIGKILLs one still alive after it, and removes every 0.11 file of
 * the project, dead ones included. Returns the processes that were alive.
 */
export async function stopLegacyDaemonProcesses(input: LegacyInput & { logger?: Logger; waitMs?: number }): Promise<LegacyDaemonProcess[]> {
    const waitMs = input.waitMs ?? DAEMON_IDLE_STOP_WAIT_MS;
    const stopped: LegacyDaemonProcess[] = [];
    // The supervisor first: alive, it would respawn the daemons.
    const listed = (await listLegacyDaemonProcesses(input)).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'supervisor' ? -1 : 1));
    for (const legacy of listed) {
        if (legacy.pid !== undefined) {
            const files = { pidFilePath: legacy.pidFilePath, metaFilePath: legacy.metaFilePath };
            const graceful = await stopSupervisor({ ...files, force: false, waitMs });
            if (graceful.status === 'failed') {
                input.logger?.warn(`${legacyProcessLabel(legacy)} did not stop on SIGTERM: killing it`);
                await stopSupervisor({ ...files, force: true, waitMs });
            }
            input.logger?.info(`stopped the ${legacyProcessLabel(legacy)}`);
            stopped.push(legacy);
        }
        await unlinkBestEffort(legacy.files);
    }
    return stopped;
}
