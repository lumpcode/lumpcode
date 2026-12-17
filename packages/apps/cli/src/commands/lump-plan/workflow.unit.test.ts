import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createTempTestDirs, initLocalGitRepo, removeTempTestDirs } from '../../utils';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { MIGRATE_0_12_DOCS_URL } from '../../utils/validateLumpJsConfigFields';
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

    async function expectLoadFailure(
        plan: (options: { json?: boolean }) => ReturnType<ReturnType<typeof command.handlerMaker>>,
        message: string,
    ) {
        for (const json of [false, true]) {
            const result = await plan({ json });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages).toEqual([message]);
        }
    }

    for (const [source, entry] of [
        [`steps: ['do it']`, "steps (write the lump's work as workflow)"],
        [`prompt: { promptFn: () => 'hello' }`, 'prompt (call agent.prompt() inside workflow)'],
        [`registerCommands: ['cursor']`, 'registerCommands (delete it: presets and command modules load on first use)'],
        ['skipCommitAndPush: true', 'skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump)'],
    ] as const) {
        it.skip(`fails in text and --json on ${source.split(':')[0]}, with no plan`, async () => {
            await withProject(async ({ lumpDir, plan }) => {
                await fs.writeFile(path.join(lumpDir, 'config.js'), workflowConfigWith(source), 'utf-8');
                await expectLoadFailure(
                    plan,
                    `Lump fields removed in 0.12.0: ${entry}. See ${MIGRATE_0_12_DOCS_URL}`,
                );
            });
        });
    }

    it.skip('fails a prompt lump with no workflow with the removed-fields message only', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.writeFile(path.join(lumpDir, 'config.js'), STEPS_CONFIG_JS, 'utf-8');
            await expectLoadFailure(
                plan,
                `Lump fields removed in 0.12.0: prompt (call agent.prompt() inside workflow). See ${MIGRATE_0_12_DOCS_URL}`,
            );
        });
    });

    it.skip('fails a module path workflow with the import hint', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.writeFile(path.join(lumpDir, 'workflow.js'), 'export default async () => ({ message: \'ok\' });\n', 'utf-8');
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  workflow: './workflow.js',
};
`,
                'utf-8',
            );
            await expectLoadFailure(
                plan,
                "Function fields take a function since 0.12.0, not a module path: workflow ('./workflow.js'). "
                    + "Import the module in config.ts and pass the function, for example: import workflow from './workflow.js'. "
                    + `See ${MIGRATE_0_12_DOCS_URL}`,
            );
        });
    });

    it('plans a lump with an unknown key and a lumpVariables key named steps', async () => {
        await withProject(async ({ lumpDir, plan }) => {
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                workflowConfigWith(`toto: 1,\n  lumpVariables: { model: 'x', steps: 1 }`),
                'utf-8',
            );
            const result = await plan({ json: true });
            expect(result.success, result.success ? '' : result.data.messages.join('\n')).toBe(true);
            if (!result.success) throw new Error('unreachable');
            expect(result.data.data).toMatchObject({ valid: true });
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
