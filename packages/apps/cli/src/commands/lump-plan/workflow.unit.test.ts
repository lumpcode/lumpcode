import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, initLocalGitRepo, removeTempTestDirs } from '../../utils';
import { writeJsonFile } from '../../utils/writeJsonFile';
import {
    REMOVED_FIELD_MESSAGES,
    resetRemovedFieldWarnings,
    WORKFLOW_REQUIRED,
} from '../../utils/validateLumpJsConfigFields';
import { JSON_LUMP_CONFIG_REMOVED } from '../../utils/getJsConfigFromLumpName';
import { command } from './main';
import { inProcessBranchInspection } from '../../testing/inProcessBranchInspection';

const STEPS_CONFIG_JS = `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  prompt: {
    promptFn: () => 'hello',
    commandFn: () => ({ executable: 'test-cli', args: [] }),
  },
};
`;

const WORKFLOW_CONFIG_JS = `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  async workflow() {
    return { message: 'ok' };
  },
};
`;

function workflowConfigWith(field: string): string {
    return `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  ${field},
  async workflow() { return { message: 'ok' }; },
};
`;
}

describe('lump-plan workflow', () => {
    async function withProject(run: (input: {
        projectRoot: string;
        localConfigFolderPath: string;
        globalConfigFolderPath: string;
        lumpDir: string;
        plan: (options: { json?: boolean; contexts?: boolean }) => ReturnType<ReturnType<typeof command.handlerMaker>>;
    }) => Promise<void>) {
        const dirs = await createTempTestDirs({ prefix: 'lump-plan-workflow-' });
        const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = dirs;
        const lumpDir = path.join(localConfigFolderPath, 'lumps', 'my-lump');
        try {
            await fs.mkdir(lumpDir, { recursive: true });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'local.json'),
                data: { mode: 'dedicated', primaryBranch: 'main' },
            });
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'plan-workflow-test' },
            });
            initLocalGitRepo({ cwd: projectRoot });
            await fs.writeFile(path.join(lumpDir, 'config.js'), WORKFLOW_CONFIG_JS, 'utf-8');

            const handler = command.handlerMaker({
                projectRoot,

                runBranchInspection: inProcessBranchInspection({ projectRoot }),
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
            });
            await run({
                projectRoot,
                localConfigFolderPath,
                globalConfigFolderPath: globalConfigFolderPath!,
                lumpDir,
                plan: (options) => handler({
                    options,
                    arguments: { lumpName: 'my-lump' },
                }),
            });
        } finally {
            await removeTempTestDirs(dirs);
        }
    }

    function outputOf(result: Awaited<ReturnType<ReturnType<typeof command.handlerMaker>>>) {
        expect(result.success, result.success ? '' : result.data.messages.join('\n')).toBe(true);
        if (!result.success) throw new Error('unreachable');
        return result.data;
    }

    beforeEach(() => {
        resetRemovedFieldWarnings();
    });

    for (const [field, source] of [
        ['steps', `steps: ['do it']`],
        ['prompt', `prompt: { promptFn: () => 'hello' }`],
        ['registerCommands', `registerCommands: ['cursor']`],
    ] as const) {
        it(`warns that ${field} is ignored in text and --json, and the lump plans`, async () => {
            await withProject(async ({ lumpDir, plan }) => {
                await fs.writeFile(path.join(lumpDir, 'config.js'), workflowConfigWith(source), 'utf-8');

                const human = outputOf(await plan({}));
                expect(human.messages).toContain(REMOVED_FIELD_MESSAGES[field]);

                resetRemovedFieldWarnings();
                const json = outputOf(await plan({ json: true }));
                expect(json.data).toMatchObject({
                    valid: true,
                    warnings: [REMOVED_FIELD_MESSAGES[field]],
                });
            });
        });
    }

    it('fails a lump with no workflow, after the removed-field warning', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.writeFile(path.join(lumpDir, 'config.js'), STEPS_CONFIG_JS, 'utf-8');
            const result = await plan({ json: true });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages.join('\n')).toBe(
                [REMOVED_FIELD_MESSAGES.prompt, WORKFLOW_REQUIRED].join('\n'),
            );
        });
    });

    it('reports a non-function workflow', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  workflow: 1,
};
`,
                'utf-8',
            );
            const result = await plan({ json: true });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages.join('\n')).toContain('workflow must be a function (got number).');
        });
    });

    it('fails a JSON-only lump with the removal message', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.rm(path.join(lumpDir, 'config.js'));
            await writeJsonFile({
                filePath: path.join(lumpDir, 'config.json'),
                data: { contextListJson: { NAME: '{NAME}.md' } },
            });
            for (const json of [false, true]) {
                const result = await plan({ json });
                expect(result.success).toBe(false);
                if (result.success) throw new Error('unreachable');
                expect(result.data.messages).toContain(JSON_LUMP_CONFIG_REMOVED);
            }
        });
    });
});
