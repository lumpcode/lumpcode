import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { execGit } from '../../utils/execGit';
import { resetWorkspaceStrategyWarnings } from '../../utils/readProjectLocalConfig';
import { openSessionRegistry, type SessionRecord } from '../../utils/sessionRegistry';
import { command } from './main';

describe('session-delete in dedicated mode', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;
    let deletedFile: string;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'session-delete-dedicated-' });
        deletedFile = path.join(project.globalConfigFolderPath, 'deleted.jsonl');
    });

    afterEach(async () => {
        resetWorkspaceStrategyWarnings();
        await project.cleanup();
    });

    it('loads a project command from the record\'s discovery branch, not the current checkout', async () => {
        // `.lumpcode/commands/gamma.ts` exists on origin/feature only; the checkout stays on main.
        execGit('switch -q -c feature', project.projectRoot);
        const commandsDir = path.join(project.localConfigFolderPath, 'commands');
        await fs.mkdir(commandsDir, { recursive: true });
        await fs.writeFile(path.join(commandsDir, 'gamma.ts'), [
            `import { appendFileSync } from 'node:fs';`,
            `export const command = async () => ({ executable: process.execPath, args: ['-e', ''] });`,
            `export const deleteSession = async ({ sessionId }: { sessionId: string }) => {`,
            `    appendFileSync(${JSON.stringify(deletedFile)}, sessionId + '\\n');`,
            `};`,
            '',
        ].join('\n'));
        execGit('add -A', project.projectRoot);
        execGit('commit -q -m "command gamma"', project.projectRoot);
        execGit('push -q origin feature', project.projectRoot);
        execGit('switch -q main', project.projectRoot);

        const record: SessionRecord = {
            sessionId: 'on-feature', lump: 'alpha', context: 'a.ts', command: 'gamma', loadable: true, cwd: '/workspace/f',
            baseBranch: 'main', discoveryBranch: 'feature', lifespan: 'ephemeral', owner: { pid: 1, startId: 'x' }, lastUsedAt: '2026-12-20T10:00:00.000Z',
        };
        await openSessionRegistry({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, logger: createSpyLogger() }).put(record);

        const result = await command.handlerMaker({
            projectRoot: project.projectRoot,
            localConfigFolderPath: project.localConfigFolderPath,
            globalConfigFolderPath: project.globalConfigFolderPath,
        })({ options: { lump: 'alpha' }, arguments: {} });

        expect(result.success).toBe(true);
        expect(result.data.messages).toEqual(['Deleted 1 session(s):', 'alpha / a.ts / anonymous (gamma on-feature)']);
        expect((await fs.readFile(deletedFile, 'utf8')).split('\n').filter(Boolean)).toEqual(['on-feature']);
    });
});
