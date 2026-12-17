import type { SpawnOptions } from 'node:child_process';
import { expect } from 'vitest';

import { command as stopCommand } from '../commands/stop/main';
import { DEFAULT_DAEMON_CRON_SETUP } from '../consts';
import {
    readProjectLocalConfig,
    resolveDaemonPaths,
    spawnDetachedLumpcodeWithPidFile,
    toDesired,
    toForegroundArgs,
    toMetaWrite,
    writeStartDaemonDesired,
    type ResolvedDaemonPaths,
    type StartDaemonRecipe,
} from '../utils';
import { aliveDaemonSpawnFn } from './aliveDaemonSpawn';
import { waitForAliveDaemonChildMeta, waitForDaemonPidFile } from './waitForDaemonPidFile';


export type AliveDaemonTestPaths = {
    pidFilePath: string;
    metaFilePath: string;
    logFilePath: string;
    daemonId: string;
    projectName: string;
};

/**
 * Spawns a legacy start-daemon the way `start` did before the orchestrator: writes desired.json,
 * claims the PID file and stub meta, and spawns `start --foreground …` through `spawnFn`
 * (default `aliveDaemonSpawnFn`). Stop / status tests use it for daemons still on disk.
 */
export async function spawnLegacyDaemon(input: {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    daemonId?: string;
    /** Comma-separated lump names; a single name also names the daemon when `daemonId` is omitted. */
    include?: string;
    cronSetup?: string;
    spawnFn?: typeof aliveDaemonSpawnFn;
}): Promise<ResolvedDaemonPaths> {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath, spawnFn = aliveDaemonSpawnFn } = input;
    const includeNames = (input.include ?? '').split(',').map((name) => name.trim()).filter(Boolean);
    const daemonId = input.daemonId?.trim() || (includeNames.length === 1 ? includeNames[0]! : 'global');
    const pathsResult = await resolveDaemonPaths({ projectRoot, localConfigFolderPath, globalConfigFolderPath, daemonId });
    if (!pathsResult.success) throw new Error(pathsResult.data);
    const localConfig = await readProjectLocalConfig({ localConfigFolderPath });
    if (!localConfig.success) throw new Error(localConfig.data);
    const recipe: StartDaemonRecipe = {
        projectRoot,
        daemonId,
        cronSetup: input.cronSetup ?? DEFAULT_DAEMON_CRON_SETUP,
        workspaceStrategy: localConfig.data.workspaceStrategy,
        ...(includeNames.length ? { include: includeNames } : {}),
    };
    const { desiredFilePath, logFilePath, pidFilePath, metaFilePath } = pathsResult.data;
    const desiredWrite = await writeStartDaemonDesired({ desiredFilePath, desired: toDesired(recipe) });
    if (!desiredWrite.success) throw new Error(desiredWrite.data);
    const spawned = await spawnDetachedLumpcodeWithPidFile({
        extraArgs: toForegroundArgs(recipe),
        cwd: projectRoot,
        logFilePath,
        pidFilePath,
        spawnFn,
        stubMeta: { filePath: metaFilePath, data: toMetaWrite(recipe) },
    });
    if (!spawned.success) throw new Error(spawned.data);
    return pathsResult.data;
}

export async function withAliveDaemon(input: {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    daemonId?: string;
    /** @deprecated equivalent to start `--include=<name>` */
    lumpName?: string;
    include?: string;
    cronSetup?: string;
    /** When true, stop uses `--force`. Default false. */
    forceStop?: boolean;
    /** Extra daemon ids stopped in `finally` after the primary. */
    alsoStopDaemonIds?: string[];
    spawnFn?: (
        command: string,
        args?: readonly string[] | SpawnOptions,
        options?: SpawnOptions,
    ) => unknown;
    run: (paths: AliveDaemonTestPaths) => Promise<void>;
}): Promise<void> {
    const {
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        daemonId,
        lumpName,
        include,
        cronSetup,
        forceStop = false,
        alsoStopDaemonIds = [],
        spawnFn = aliveDaemonSpawnFn,
        run,
    } = input;

    const { pidFilePath, metaFilePath, logFilePath, projectName, daemonId: pathsDaemonId } = await spawnLegacyDaemon({
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        daemonId,
        include: include ?? lumpName,
        cronSetup,
        spawnFn: spawnFn as typeof aliveDaemonSpawnFn,
    });
    const resolvedId = pathsDaemonId;
    await waitForDaemonPidFile(pidFilePath);
    await waitForAliveDaemonChildMeta(metaFilePath);

    const stopHandle = stopCommand.handlerMaker({
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
    });
    const stopOptions = forceStop ? { force: true as const } : {};

    try {
        await run({ pidFilePath, metaFilePath, logFilePath, daemonId: pathsDaemonId, projectName });
    } finally {
        for (const id of [resolvedId, ...alsoStopDaemonIds]) {
            await stopHandle({ options: { ...stopOptions, daemonId: id }, arguments: {} });
        }
    }
}
