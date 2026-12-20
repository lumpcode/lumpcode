import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../types';
import { withTsLumpProject } from '../../../testing/tsLumpFixtures';
import { getJsConfigFromLumpName } from '../../getJsConfigFromLumpName';
import { noopLogger } from '../../noopLogger';
import { WORKFLOW_REQUIRED } from '../../validateLumpJsConfigFields';
import { jsConfigToRunLumpInput } from '../main';
import {
    assertFailure,
    assertSuccess,
    DEFAULT_TEST_GLOBAL_CONFIG,
    DEFAULT_TEST_LOCAL_CONFIG,
    DEFAULT_TEST_PROJECT_BASE_BRANCH,
    DEFAULT_TEST_WORKSPACE,
} from './testHelpers';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

function workflowLump(fields: Record<string, unknown> = {}): LumpJsConfig {
    return {
        contexts: [{ name: 'ctx', variables: {} }],
        ...fields,
    } as LumpJsConfig;
}

function resolveWorkflow(
    fields: Record<string, unknown>,
    opts: {
        logger?: Logger;
        lumpName?: string;
        localConfigFolderPath?: string;
        globalConfigFolderPath?: string;
        executionWorkspacePath?: string;
    } = {},
) {
    return jsConfigToRunLumpInput({
        config: workflowLump(fields),
        lumpName: opts.lumpName ?? 'my-lump',
        localConfigFolderPath: opts.localConfigFolderPath ?? DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: opts.globalConfigFolderPath ?? DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: opts.executionWorkspacePath ?? DEFAULT_TEST_WORKSPACE,
        logger: opts.logger ?? noopLogger,
    });
}

describe('workflow lump config', () => {
    it('loads a workflow function from config.js', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, globalConfigFolderPath, lumpName, projectRoot }) => {
            await fs.writeFile(
                path.join(lumpDir, 'config.js'),
                `export default {
  contexts: [{ name: 'ctx', variables: {} }],
  async workflow() { return { message: 'from-js' }; },
};
`,
                'utf-8',
            );
            const loaded = assertSuccess(await getJsConfigFromLumpName({ lumpName, localConfigFolderPath }));
            const data = assertSuccess(await jsConfigToRunLumpInput({
                config: loaded,
                lumpName,
                localConfigFolderPath,
                globalConfigFolderPath,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
                logger: noopLogger,
            }));
            expect(data.steps).toBeUndefined();
            expect(await data.workflow?.({} as never)).toEqual({ message: 'from-js' });
        });
    });

    it('loads a workflow function from config.ts', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, globalConfigFolderPath, lumpName, projectRoot }) => {
            await fs.writeFile(
                path.join(lumpDir, 'config.ts'),
                `export default {
  contexts: [{ name: 'ctx', variables: {} }],
  async workflow({ context }: { context: { name: string } }) {
    return { message: context.name };
  },
};
`,
                'utf-8',
            );
            const loaded = assertSuccess(await getJsConfigFromLumpName({ lumpName, localConfigFolderPath }));
            const data = assertSuccess(await jsConfigToRunLumpInput({
                config: loaded,
                lumpName,
                localConfigFolderPath,
                globalConfigFolderPath,
                projectBaseBranch: 'main',
                executionWorkspacePath: projectRoot,
                logger: noopLogger,
            }));
            expect(data.steps).toBeUndefined();
            const result = await data.workflow?.({ context: { name: 'ctx', variables: {} } } as never);
            expect(result).toEqual({ message: 'ctx' });
        });
    });

    it('fails a lump with no workflow', async () => {
        assertFailure(await resolveWorkflow({ agent: { command: 'claude' } } as Partial<LumpJsConfig>), WORKFLOW_REQUIRED);
    });

    it('rejects a workflow that is not a function', async () => {
        assertFailure(
            await resolveWorkflow({ workflow: 1 }),
            'workflow must be a function (got number).',
        );
        assertFailure(
            await resolveWorkflow({ workflow: { not: 'a function' } }),
            'workflow must be a function (got object).',
        );
    });

    it('rejects a module path string as a non-function workflow', async () => {
        assertFailure(await resolveWorkflow({ workflow: './workflow.ts' }), 'workflow must be a function (got string).');
    });

    it('leaves timeoutMillis unset so the engine default of 2 hours applies', async () => {
        const data = assertSuccess(await resolveWorkflow({
            workflow: async () => ({ message: 'ok' }),
        }));
        expect(data.timeoutMillis).toBeUndefined();
        expect(data.timeoutMillis ?? TWO_HOURS_MS).toBe(TWO_HOURS_MS);
        expect(data.steps).toBeUndefined();
    });

    it('forwards timeoutMillis as the whole-workflow limit', async () => {
        const data = assertSuccess(await resolveWorkflow({
            workflow: async () => ({ message: 'ok' }),
            timeoutMillis: 90_000,
        }));
        expect(data.timeoutMillis).toBe(90_000);
        expect(data.steps).toBeUndefined();
    });

    describe('removed cursor preset', () => {
        const CURSOR_REMOVED =
            "The cursor preset was removed in 0.12.0: use command: 'grok' instead. See https://www.lumpcode.com/docs/reference/migrate-0-12";

        function resolveAgent(
            command: string,
            dirs: { localConfigFolderPath: string; globalConfigFolderPath: string; projectRoot: string },
        ) {
            return resolveWorkflow(
                { agent: { command }, workflow: async () => ({}) },
                { ...dirs, executionWorkspacePath: dirs.projectRoot },
            );
        }

        it('fails agent.command cursor at load, naming grok and the migration page', async () => {
            await withTsLumpProject(async (dirs) => {
                assertFailure(await resolveAgent('cursor', dirs), CURSOR_REMOVED);
            });
        });

        it('loads a project command named cursor', async () => {
            await withTsLumpProject(async (dirs) => {
                await fs.mkdir(path.join(dirs.localConfigFolderPath, 'commands'), { recursive: true });
                await fs.writeFile(
                    path.join(dirs.localConfigFolderPath, 'commands', 'cursor.js'),
                    'export const command = () => ({ executable: "my-cursor", args: [] });\n',
                    'utf-8',
                );
                const data = assertSuccess(await resolveAgent('cursor', dirs));
                expect(data.workflow).toEqual(expect.any(Function));
            });
        });

        it('keeps the generic failure for an unknown tag', async () => {
            await withTsLumpProject(async (dirs) => {
                const result = await resolveAgent('unknown-agent', dirs);
                expect(result.success).toBe(false);
                expect(result.data).toMatch(/^Failed to load command module 'unknown-agent'/);
                expect(result.data).not.toContain('grok');
            });
        });
    });
});
