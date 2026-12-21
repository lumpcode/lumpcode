import * as path from 'node:path';

import { pathExists, type Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import { ensureDiscoveryWorktreeLatest } from '../ensureDiscoveryWorktreeLatest';
import { getCommandPath } from '../getCommandPath';
import { spawnInternalEntry, type SessionDeletionEntryInput } from '../internalEntry';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolveImportable } from '../resolveImportable';
import type { SessionRecord } from '../sessionRegistry';
import { workerLogFilePath } from '../workerPaths';

/** `<lump> / <context> / <name or anonymous> (<command> <sessionId>)`: how a record is named in logs and `session-delete`. */
export function describeSessionRecord(record: SessionRecord): string {
    return `${record.lump} / ${record.context} / ${record.name ?? 'anonymous'} (${record.command} ${record.sessionId})`;
}

/**
 * Deletes the agent's data of each record (taken from the registry first) through its command
 * module's `deleteSession`. A module that cannot be loaded, has no `deleteSession`, or throws
 * gives one warning per record and no retry. Never throws.
 */
export async function deleteSessionData(input: {
    records: SessionRecord[];
    loadCommandModule: (record: SessionRecord) => Promise<AgentCommandModule | undefined>;
    logger: Logger;
}): Promise<{ deleted: SessionRecord[]; leftData: SessionRecord[] }> {
    const { records, loadCommandModule, logger } = input;
    const deleted: SessionRecord[] = [];
    const leftData: SessionRecord[] = [];
    for (const record of records) {
        let reason: string;
        try {
            const mod = await loadCommandModule(record);
            if (mod === undefined) {
                reason = 'its command module cannot be loaded';
            } else if (typeof mod.deleteSession !== 'function') {
                reason = 'its command module has no deleteSession';
            } else {
                await mod.deleteSession({ sessionId: record.sessionId, workspacePath: record.cwd });
                deleted.push(record);
                continue;
            }
        } catch (error) {
            reason = error instanceof Error ? error.message : String(error);
        }
        leftData.push(record);
        logger.warn(`Session ${describeSessionRecord(record)}: agent data left (${reason}).`);
    }
    return { deleted, leftData };
}

/**
 * Where a record's command module is loaded from outside its scope (D13), in `getCommandPath`'s
 * order: `<projectConfigFolderPath>/commands/`, then `~/.lumpcode/commands/`, then the installed
 * presets of this CLI version. `projectConfigFolderPath` is the `.lumpcode/` folder of the tree
 * the record's discovery branch is checked out in (`deleteSessionsOutOfProcess` passes its slot's);
 * without it, the current checkout's; `null` when no tree of that branch can be had (project
 * commands are then not looked up). An inline command (`loadable: false`) or a missing module:
 * undefined.
 */
export async function loadSessionCommandModule(input: {
    record: SessionRecord;
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
    projectConfigFolderPath?: string | null;
}): Promise<AgentCommandModule | undefined> {
    const { record, logger } = input;
    if (!record.loadable) return undefined;
    const projectConfigFolderPath = input.projectConfigFolderPath === undefined ? path.join(input.projectRoot, '.lumpcode') : input.projectConfigFolderPath;
    const importPath = await getCommandPath(record.command, {
        ...(projectConfigFolderPath === null ? {} : { localConfigFolderPath: projectConfigFolderPath }),
        globalConfigFolderPath: input.globalConfigFolderPath,
    });
    if (!(await pathExists(importPath))) {
        logger.verbose(`command module ${record.command} not found on ${record.discoveryBranch}`);
        return undefined;
    }
    const mod = await resolveImportable<AgentCommandModule>(importPath, null);
    if (!mod.success) throw new Error(mod.data);
    return {
        command: mod.data.command,
        ...(mod.data.deleteSession ? { deleteSession: mod.data.deleteSession } : {}),
    };
}

/**
 * The deletion child's body (D13): records grouped by discovery branch; in dedicated mode each
 * group takes one discovery worktree slot moved to the latest `origin/<discoveryBranch>` (waiting
 * for a free slot), deletes its records' data with the modules of that tree, then releases the
 * slot. Shared mode reads the current checkout. When no slot can be had (the branch was deleted
 * after a merge, a fetch failed), the group's global commands and presets are still loaded; only
 * its project commands leave their data (one warning per record).
 */
export async function deleteSessionsOutOfProcess(input: {
    records: SessionRecord[];
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    logger: Logger;
}): Promise<{ deleted: SessionRecord[]; leftData: SessionRecord[] }> {
    const { records, projectRoot, globalConfigFolderPath, projectName, logger } = input;
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
    const onDisk = await readProjectLocalConfig({ localConfigFolderPath, logger });
    const dedicated = onDisk.success && onDisk.data.mode === 'dedicated';
    const config = dedicated ? await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary', logger }) : onDisk;
    const resolved = config.success ? config.data : undefined;

    const groups = new Map<string, SessionRecord[]>();
    for (const record of records) {
        const branch = dedicated ? record.discoveryBranch : '';
        groups.set(branch, [...(groups.get(branch) ?? []), record]);
    }
    const result = { deleted: [] as SessionRecord[], leftData: [] as SessionRecord[] };
    for (const [branch, group] of groups) {
        let projectConfigFolderPath: string | null = localConfigFolderPath;
        let release = async () => undefined as void;
        if (dedicated && group.some((record) => record.loadable)) {
            const slot = await ensureDiscoveryWorktreeLatest({
                projectRoot,
                globalConfigFolderPath,
                projectName,
                branch,
                maxDiscoveryWorktrees: resolved?.maxDiscoveryWorktrees ?? resolved?.maxParallelRun ?? 1,
                envFiles: resolved?.envFiles ?? [],
                ...(resolved?.refreshCommand ? { refreshCommand: resolved.refreshCommand } : {}),
                logger,
            });
            if (slot.success) {
                projectConfigFolderPath = path.join(slot.data.path, '.lumpcode');
                release = slot.data.release;
            } else {
                logger.warn(`No discovery worktree slot at ${branch} for session deletion, project commands not loaded: ${slot.data.error}`);
                projectConfigFolderPath = null;
            }
        }
        try {
            const done = await deleteSessionData({
                records: group,
                loadCommandModule: (record) => loadSessionCommandModule({ record, projectRoot, globalConfigFolderPath, projectName, logger, projectConfigFolderPath }),
                logger,
            });
            result.deleted.push(...done.deleted);
            result.leftData.push(...done.leftData);
        } finally {
            await release();
        }
    }
    return result;
}

/**
 * Starts the deletion child (internal entry `session-deletion`) detached, output to `worker.log`;
 * returns at once. One child per discovery branch: a process imports a module once per path
 * (Node caches it), and two branches may be read in the same slot, so one process loading the
 * project commands of two branches could call the first branch's module for the second.
 */
export function spawnSessionDeletion(input: {
    records: SessionRecord[];
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    /** Tests only: the script the child runs. Default: this CLI's bundle. */
    entryScript?: string;
}): void {
    const { records, entryScript, ...rest } = input;
    const byBranch = new Map<string, SessionRecord[]>();
    for (const record of records) byBranch.set(record.discoveryBranch, [...(byBranch.get(record.discoveryBranch) ?? []), record]);
    for (const group of byBranch.values()) {
        const entryInput: SessionDeletionEntryInput = { ...rest, records: group };
        spawnInternalEntry({
            entry: 'session-deletion',
            input: entryInput,
            detached: true,
            cwd: input.projectRoot,
            logPath: workerLogFilePath(input),
            ...(entryScript ? { entryScript } : {}),
        });
    }
}
