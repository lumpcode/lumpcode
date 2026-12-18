import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { LumpExecution } from '../types/LumpExecution';
import { createTempTestDirs, removeTempTestDirs } from '../utils/createTempTestDirs';
import { openExecutionQueue } from '../utils/executionQueue';
import { execGit } from '../utils/execGit';
import { initBareRemoteAndCheckout } from '../utils/initBareRemoteAndCheckout';
import { writeJsonFile } from '../utils/writeJsonFile';

export const EXECUTOR_TEST_PROJECT = 'executor-test';

/**
 * A real repo with a bare remote under `os.tmpdir()`: committed `project.json`, `.gitignore`
 * and lump configs on `origin/main`, an ignored `local.json`, and a global folder for the
 * worker's queues. The executor loads lumps from the remote's tree, so `writeLump` commits and
 * pushes.
 */
export async function createExecutorProject(input: {
    prefix: string;
    projectJson?: Record<string, unknown>;
    localJson?: Record<string, unknown>;
    gitignore?: string[];
}) {
    const dirs = await createTempTestDirs({ prefix: input.prefix });
    const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = dirs;
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    await fs.writeFile(
        path.join(projectRoot, '.gitignore'),
        [
            '.lumpcode/local.json',
            '.lumpcode/worktrees/',
            '.lumpcode/discovery/',
            '.lumpcode/**/transcripts/',
            '.lumpcode/**/history/',
            '.lumpcode/.cache/',
            '.lumpcode/.types/',
            ...(input.gitignore ?? []),
            '',
        ].join('\n'),
    );
    await writeJsonFile({
        filePath: path.join(localConfigFolderPath, 'project.json'),
        data: { projectName: EXECUTOR_TEST_PROJECT, ...input.projectJson },
    });
    await writeJsonFile({
        filePath: path.join(localConfigFolderPath, 'local.json'),
        data: { mode: 'dedicated', primaryBranch: 'main', ...input.localJson },
    });
    execGit('add -A', projectRoot);
    execGit('commit -m "lumpcode project"', projectRoot);
    execGit('push origin main', projectRoot);

    const queue = openExecutionQueue({ globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });

    return {
        ...dirs,
        queue,
        /** Commits `.lumpcode/lumps/<lumpName>/config.ts` and pushes it to `origin/main`. */
        async writeLump(lumpName: string, configTs: string): Promise<void> {
            const lumpDir = path.join(localConfigFolderPath, 'lumps', lumpName);
            await fs.mkdir(lumpDir, { recursive: true });
            await fs.writeFile(path.join(lumpDir, 'config.ts'), configTs, 'utf8');
            execGit('add -A', projectRoot);
            execGit(`commit -m "lump ${lumpName}"`, projectRoot);
            execGit('push origin main', projectRoot);
        },
        lumpExecution(fields: Partial<LumpExecution> & Pick<LumpExecution, 'id' | 'lumpName' | 'contextNames'>): LumpExecution {
            return {
                version: 1,
                createdAt: new Date().toISOString(),
                trigger: 'run',
                discoveryBranch: 'main',
                plannedSha: execGit('rev-parse origin/main', projectRoot),
                baseBranch: 'main',
                branchSuffix: fields.contextNames.length === 1 ? fields.contextNames[0]! : fields.id.slice(3, 11),
                ...fields,
            };
        },
        remoteBranches(): string[] {
            return execGit('for-each-ref "--format=%(refname:short)" refs/heads', remoteDir).split('\n').filter(Boolean);
        },
        localBranches(): string[] {
            return execGit('for-each-ref "--format=%(refname:short)" refs/heads', projectRoot).split('\n').filter(Boolean);
        },
        cleanup: () => removeTempTestDirs(dirs),
    };
}

/** A lump whose workflow writes `<context>.txt` with its variables, through `shell`. */
/** `workflowPrelude` is inserted at the start of the workflow body, where `context`, `shell`, `once` and `workspacePath` are in scope. */
export function writingLumpConfig(input: { contexts: Array<{ name: string; variables?: Record<string, string>; dependsOnContexts?: string[] }>; extra?: string; workflowPrelude?: string }): string {
    return `export default {
  getContextListFn: () => ${JSON.stringify(
      input.contexts.map((c) => ({
          name: c.name,
          variables: c.variables ?? {},
          ...(c.dependsOnContexts ? { options: { dependsOnContexts: c.dependsOnContexts } } : {}),
      })),
  )},
  async workflow({ context, shell, once, workspacePath }) {
${input.workflowPrelude ?? ''}
    const ran = await shell('printf %s ' + JSON.stringify(JSON.stringify(context.variables)) + ' > ' + context.name + '.txt');
    if (!ran.succeeded) return { succeeded: false, push: false, message: ran.output };
    return { message: 'wrote ' + context.name };
  },
${input.extra ?? ''}};
`;
}
