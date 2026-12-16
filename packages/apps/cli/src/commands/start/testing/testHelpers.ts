import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { setDaemonTestGlobalConfigFolder } from '../../../testing';
import { killFixtures, WORKER_PROCESS_FIXTURE } from '../../../testing/workerProcessFixture';
import { listLiveWorkerProcessLockHolders } from '../../../utils/workerLocks';
import { command } from '../main';
import {
    createTempTestDirs,
    initBareRemoteAndCheckout,
    removeTempTestDirs,
    writeJsonFile,
} from '../../../utils';

export type StartTestProject = {
    projectRoot: string;
    remoteDir: string;
    globalConfigFolderPath: string;
};

export type StartHandlerDeps = StartTestProject & {
    localConfigFolderPath?: string;
};

export function localConfigFolderPath(projectRoot: string): string {
    return path.join(projectRoot, '.lumpcode');
}

export async function writeDefaultProjectJson(projectRoot: string, projectName: string) {
    await writeJsonFile({
        filePath: path.join(projectRoot, '.lumpcode', 'project.json'),
        data: { projectName },
    });
}

export async function writeDefaultLocalJson(
    projectRoot: string,
    overrides: { disabled?: boolean; workspaceStrategy?: 'checkout' | 'worktree' } = {},
) {
    await writeJsonFile({
        filePath: path.join(projectRoot, '.lumpcode', 'local.json'),
        data: { mode: 'dedicated', primaryBranch: 'main', ...overrides },
    });
}

export async function setupStartTestRepo(options: {
    tmpPrefix: string;
    projectName?: string;
}): Promise<StartTestProject> {
    const { tmpPrefix, projectName } = options;
    const { projectRoot, remoteDir, globalConfigFolderPath } = await createTempTestDirs({ prefix: `${tmpPrefix}-` });
    setDaemonTestGlobalConfigFolder(globalConfigFolderPath);
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    await fs.mkdir(path.join(projectRoot, '.lumpcode', 'lumps'), { recursive: true });
    await fs.writeFile(path.join(projectRoot, 'README.md'), '# test\n', 'utf-8');
    await writeDefaultProjectJson(projectRoot, projectName ?? 'start-test-project');
    return { projectRoot, remoteDir, globalConfigFolderPath };
}

/** Kills every fixture supervisor of the project, then removes its folders. */
export async function teardownStartTestRepo(project: StartTestProject & { projectName?: string }): Promise<void> {
    const projectName = project.projectName ?? 'start-test-project';
    killFixtures((await listLiveWorkerProcessLockHolders({ globalConfigFolderPath: project.globalConfigFolderPath, projectName, process: 'supervisor' })).map((holder) => holder.pid));
    await removeTempTestDirs(project);
}

export function makeStartHandler(
    deps: StartHandlerDeps,
    overrides: Partial<Parameters<typeof command.handlerMaker>[0]> = {},
) {
    return command.handlerMaker({
        projectRoot: deps.projectRoot,
        localConfigFolderPath:
            deps.localConfigFolderPath ?? localConfigFolderPath(deps.projectRoot),
        globalConfigFolderPath: deps.globalConfigFolderPath,
        // The unit suite has no CLI bundle: the fixture stands in for the supervisor.
        entryScript: WORKER_PROCESS_FIXTURE,
        lockWaitMs: 3_000,
        ...overrides,
    });
}
