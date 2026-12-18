import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { noopLogger } from '../noopLogger';
import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { writeJsonFile } from '../writeJsonFile';
import { runLumpFromJsConfigFailureMessage } from '../runLumpFromJsConfig';
import { runLumpFromLumpName } from './main';

describe('workflow config run', () => {
    it('runs on the checked-out branch and gives teardown one ContextResult per context', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-workflow-run-' });
        const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = dirs;
        const lumpName = 'wf-lump';
        const hookOut = path.join(os.tmpdir(), `lump-workflow-hook-${path.basename(projectRoot)}`);
        const lumpDir = path.join(localConfigFolderPath, 'lumps', lumpName);
        try {
            await fs.mkdir(lumpDir, { recursive: true });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'shared', primaryBranch: 'main' },
            });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'workflow-run-test' },
            });
            await fs.writeFile(
                path.join(lumpDir, 'config.ts'),
                `import { writeFileSync } from 'node:fs';

const hookOut = ${JSON.stringify(hookOut)};

export default {
  contexts: [
    { name: 'one', variables: {} },
    { name: 'two', variables: {} },
  ],
  numberOfContextsPerBranch: 2,
  async workflow({ context, shell }) {
    const ran = await shell('echo ' + context.name);
    if (!ran.succeeded) {
      return { succeeded: false, push: false, message: ran.output };
    }
    return { message: context.name };
  },
  postTeardownWorkspaceFn(input) {
    writeFileSync(hookOut, JSON.stringify(input.contextResults ?? null));
  },
};
`,
                'utf-8',
            );
            initBareRemoteAndCheckout({ projectRoot, remoteDir: remoteDir! });
            // Shared mode works in place on the checked-out branch; `lumpcode run` commits after review.
            execGit('checkout -b work', projectRoot);

            const result = await runLumpFromLumpName({
                lumpName,
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                sourceProjectRoot: projectRoot,
                logger: noopLogger,
            });
            expect(result.success, result.success ? '' : runLumpFromJsConfigFailureMessage(result.data)).toBe(true);
            if (!result.success) return;
            expect(result.data.skipped).toBe(false);
            if (result.data.skipped) throw new Error('unreachable');
            expect(result.data.result.contextNames).toEqual(['one', 'two']);

            const branch = result.data.result.branchName;
            expect(branch).toBe('work');

            const teardown = JSON.parse(await fs.readFile(hookOut, 'utf8')) as Array<{
                outcome: string;
                context: { name: string };
                result: { message?: string; succeeded: boolean; push: boolean };
            }>;
            expect(teardown.map((entry) => entry.context.name)).toEqual(['one', 'two']);
            expect(teardown.map((entry) => entry.outcome)).toEqual(['pushed', 'pushed']);
            expect(teardown.map((entry) => entry.result.message)).toEqual(['one', 'two']);
            expect(teardown.every((entry) => entry.result.succeeded && entry.result.push)).toBe(true);
        } finally {
            await fs.rm(hookOut, { force: true });
            await removeTempTestDirs(dirs);
        }
    });

    // push-per-context: unskip in the impl stage.
    it.skip('shared mode ignores push: false: the three contexts run, nothing is reset, committed or pushed', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-workflow-shared-push-' });
        const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = dirs;
        const lumpName = 'shared-push-lump';
        const lumpDir = path.join(localConfigFolderPath, 'lumps', lumpName);
        try {
            await fs.mkdir(lumpDir, { recursive: true });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'shared', primaryBranch: 'main' },
            });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'workflow-shared-push-test' },
            });
            await fs.writeFile(
                path.join(lumpDir, 'config.ts'),
                `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export default {
  contexts: [
    { name: 'a', variables: {} },
    { name: 'b', variables: {} },
    { name: 'c', variables: {} },
  ],
  numberOfContextsPerBranch: 3,
  async workflow({ context, workspacePath }) {
    writeFileSync(join(workspacePath, context.name + '.txt'), context.name);
    return context.name === 'b' ? { push: false, message: 'not ready' } : { message: 'wrote ' + context.name };
  },
};
`,
                'utf-8',
            );
            initBareRemoteAndCheckout({ projectRoot, remoteDir: remoteDir! });
            execGit('checkout -b work', projectRoot);
            const headBefore = execGit('rev-parse HEAD', projectRoot);
            const remoteRefsBefore = execGit('for-each-ref', remoteDir!);

            const result = await runLumpFromLumpName({
                lumpName,
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                sourceProjectRoot: projectRoot,
                logger: noopLogger,
            });
            expect(result.success, result.success ? '' : runLumpFromJsConfigFailureMessage(result.data)).toBe(true);
            if (!result.success || result.data.skipped) throw new Error('unreachable');
            expect(result.data.result.contextNames).toEqual(['a', 'b', 'c']);
            expect(result.data.result.contextResults?.map((entry) => entry.outcome)).toEqual(['pushed', 'notPushed', 'pushed']);
            for (const name of ['a', 'b', 'c']) {
                expect(await fs.readFile(path.join(projectRoot, `${name}.txt`), 'utf8')).toBe(name);
            }
            expect(execGit('rev-parse HEAD', projectRoot)).toBe(headBefore);
            expect(execGit('for-each-ref', remoteDir!)).toBe(remoteRefsBefore);
        } finally {
            await removeTempTestDirs(dirs);
        }
    });
});

