import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createTempTestDirs, initLocalGitRepo } from '../utils';
import { writeLocalJson, writeProjectJson } from './multiBranchFixtures';
import { writeRunnableLumpConfigTs } from './runnableLumpConfigTs';

export type WorkerCommandTestProject = {
    projectRoot: string;
    globalConfigFolderPath: string;
    localConfigFolderPath: string;
    projectName: string;
};

/** Temp dedicated-mode project for worker command tests (no bare remote). */
export async function createWorkerCommandTestProject(input: {
    prefix: string;
    projectName: string;
    lumpName?: string;
}): Promise<WorkerCommandTestProject> {
    const { prefix, projectName, lumpName = 'alpha' } = input;
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = await createTempTestDirs({
        prefix,
        remote: false,
    });
    initLocalGitRepo({ cwd: projectRoot });
    await writeRunnableLumpConfigTs({ localConfigFolderPath, lumpName });
    await writeProjectJson(localConfigFolderPath, { projectName });
    await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main' });
    await fs.writeFile(path.join(projectRoot, 'README.md'), '# test\n', 'utf-8');
    return { projectRoot, globalConfigFolderPath, localConfigFolderPath, projectName };
}
