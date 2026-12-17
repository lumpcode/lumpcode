import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, pathExists, success, type Failure, type Success } from '@lumpcode/core';

import { DEFAULT_GROUP_CRON } from '../../consts';
import type { Mode } from '../../types/Mode';
import { localConfigFolderPath } from '../localConfigFolderPath';
import { lumpsDirPath } from '../lumpDirPath';
import { projectJsonPath } from '../projectJsonPath';
import { LOCAL_CONFIG_FILE_NAME } from '../readLocalConfig';
import { writeJsonFile } from '../writeJsonFile';

export type ScaffoldLumpcodeProjectInput = {
    projectRoot: string;
    project: { projectName: string; primaryBranch: string };
    local: {
        mode: Mode;
        maxParallelRun?: number;
    };
};

/** The scaffolded group, committed with the project: every lump, every 5 minutes. */
export const GLOBAL_GROUP_RELATIVE_PATH = '.lumpcode/groups/global.json';

export function globalGroupConfig(input: { primaryBranch: string }) {
    return {
        $schema: 'https://lumpcode.com/schemas/groupConfig.schema.json',
        discoveryBranch: input.primaryBranch,
        cron: DEFAULT_GROUP_CRON,
    };
}

/** `.lumpcode/.gitignore` body. Written once by setup and project-setup. */
export const LUMPCODE_GITIGNORE_BODY = `# This file is written once.

/local.json
/.cache/
/.types/
/worktrees/
/discovery/
**/contextStatusRecord.json
**/history/
**/transcripts/
`;

/**
 * Create-only `.lumpcode/` write path: project.json, local.json, `.gitignore`, the `lumps/` and
 * `commands/` folders and the `global` group. Fails when the tree already exists.
 */
export async function scaffoldLumpcodeProject(
    input: ScaffoldLumpcodeProjectInput,
): Promise<Success<{ lumpcodeDir: string }> | Failure<string>> {
    const lumpcodeDir = localConfigFolderPath({ projectRoot: input.projectRoot });
    const lumpcodeExists = await pathExists(lumpcodeDir);
    if (lumpcodeExists) {
        return failure(`A Lumpcode project already exists at ${lumpcodeDir}`);
    }

    const localConfig: { mode: Mode; maxParallelRun?: number } = { mode: input.local.mode };
    if (input.local.maxParallelRun !== undefined && input.local.maxParallelRun !== 1) {
        localConfig.maxParallelRun = input.local.maxParallelRun;
    }

    try {
        await fs.mkdir(lumpcodeDir, { recursive: true });
        await fs.mkdir(path.join(lumpcodeDir, 'groups'));
        const [, , projectWrite, localWrite, groupWrite] = await Promise.all([
            fs.mkdir(lumpsDirPath({ localConfigFolderPath: lumpcodeDir })),
            fs.mkdir(path.join(lumpcodeDir, 'commands')),
            writeJsonFile({
                filePath: projectJsonPath({ localConfigFolderPath: lumpcodeDir }),
                data: input.project,
                pretty: true,
                trailingNewline: true,
            }),
            writeJsonFile({
                filePath: path.join(lumpcodeDir, LOCAL_CONFIG_FILE_NAME),
                data: localConfig,
                pretty: true,
                trailingNewline: true,
            }),
            writeJsonFile({
                filePath: path.join(input.projectRoot, GLOBAL_GROUP_RELATIVE_PATH),
                data: globalGroupConfig({ primaryBranch: input.project.primaryBranch }),
                pretty: true,
                trailingNewline: true,
            }),
            fs.writeFile(path.join(lumpcodeDir, '.gitignore'), LUMPCODE_GITIGNORE_BODY, 'utf-8'),
        ]);
        if (!projectWrite.success) throw new Error(projectWrite.data);
        if (!localWrite.success) throw new Error(localWrite.data);
        if (!groupWrite.success) throw new Error(groupWrite.data);
    } catch (error) {
        return failure(`Failed to initialize Lumpcode project: ${error}`);
    }

    return success({ lumpcodeDir });
}
