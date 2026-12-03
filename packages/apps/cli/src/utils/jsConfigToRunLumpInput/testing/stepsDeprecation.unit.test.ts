import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../types';
import { withTsLumpProject } from '../../../testing/tsLumpFixtures';
import { getJsConfigFromLumpName } from '../../getJsConfigFromLumpName';
import { noopLogger } from '../../noopLogger';
import {
    jsConfigToRunLumpInput,
    resetStepsDeprecationWarnings,
    STEPS_DEPRECATION_DOCS_URL,
    stepsDeprecationMessage,
} from '../main';
import {
    assertSuccess,
    DEFAULT_TEST_GLOBAL_CONFIG,
    DEFAULT_TEST_LOCAL_CONFIG,
    DEFAULT_TEST_PROJECT_BASE_BRANCH,
    DEFAULT_TEST_WORKSPACE,
    makeConfig,
    stubCommandFn,
    stubGetContextListFn,
    stubPromptFn,
} from './testHelpers';

function collectingLogger(): { logger: Logger; warnings: string[] } {
    const warnings: string[] = [];
    return {
        warnings,
        logger: { ...noopLogger, warn: (message) => { warnings.push(message); } },
    };
}

function convert(
    config: LumpJsConfig,
    opts: {
        logger: Logger;
        lumpName?: string;
        localConfigFolderPath?: string;
        globalConfigFolderPath?: string;
        stepsDeprecationWarning?: 'oncePerProcess' | 'always';
    },
) {
    return jsConfigToRunLumpInput({
        config,
        lumpName: opts.lumpName ?? 'my-lump',
        localConfigFolderPath: opts.localConfigFolderPath ?? DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: opts.globalConfigFolderPath ?? DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: DEFAULT_TEST_WORKSPACE,
        logger: opts.logger,
        ...(opts.stepsDeprecationWarning ? { stepsDeprecationWarning: opts.stepsDeprecationWarning } : {}),
    });
}

describe('steps deprecation warning', () => {
    beforeEach(() => {
        resetStepsDeprecationWarnings();
    });

    it('names the lump, the removal version and the workflow docs', () => {
        expect(stepsDeprecationMessage('cleanup')).toBe(
            `cleanup: steps are deprecated and will be removed in 0.12.0; write a workflow instead. ${STEPS_DEPRECATION_DOCS_URL}`,
        );
    });

    it('warns on a prompt lump', async () => {
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(makeConfig(), { logger }));
        expect(warnings).toEqual([stepsDeprecationMessage('my-lump')]);
    });

    it('warns on a steps lump', async () => {
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(
            makeConfig({
                prompt: undefined,
                steps: [{ promptFn: stubPromptFn, commandFn: stubCommandFn }],
            }),
            { logger },
        ));
        expect(warnings).toEqual([stepsDeprecationMessage('my-lump')]);
    });

    it('warns on a recipe config that returns steps, like featureBacklogSteps or backlogSteps', async () => {
        // Recipes return a plain LumpJsConfig: the Steps recipes put a step function in `steps`.
        const recipeConfig = {
            getContextListFn: stubGetContextListFn,
            steps: [() => [{ promptFn: stubPromptFn, commandFn: stubCommandFn }]],
        } as unknown as LumpJsConfig;
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(recipeConfig, { logger }));
        expect(warnings).toEqual([stepsDeprecationMessage('my-lump')]);
    });

    it('warns on a JSON lump', async () => {
        await withTsLumpProject(async ({ lumpDir, localConfigFolderPath, globalConfigFolderPath, lumpName }) => {
            await fs.rm(path.join(lumpDir, 'config.ts'), { force: true });
            await fs.writeFile(
                path.join(lumpDir, 'config.json'),
                JSON.stringify({
                    contextListJson: { NAME: '{NAME}.md' },
                    prompt: { promptTemplate: 'Hi', command: 'test-agent' },
                }),
                'utf-8',
            );
            const config = assertSuccess(await getJsConfigFromLumpName({ lumpName, localConfigFolderPath }));
            const { logger, warnings } = collectingLogger();
            await convert(config, { logger, lumpName, localConfigFolderPath, globalConfigFolderPath });
            expect(warnings).toContain(stepsDeprecationMessage(lumpName));
        });
    });

    it('does not warn on a workflow lump', async () => {
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(
            {
                getContextListFn: stubGetContextListFn,
                workflow: async () => ({}),
            } as LumpJsConfig,
            { logger },
        ));
        expect(warnings).toEqual([]);
    });

    it('warns once per lump per process by default', async () => {
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(makeConfig(), { logger }));
        assertSuccess(await convert(makeConfig(), { logger }));
        assertSuccess(await convert(makeConfig(), { logger, lumpName: 'other-lump' }));
        expect(warnings).toEqual([
            stepsDeprecationMessage('my-lump'),
            stepsDeprecationMessage('other-lump'),
        ]);
    });

    it('warns every time in always mode (lump-plan)', async () => {
        const { logger, warnings } = collectingLogger();
        assertSuccess(await convert(makeConfig(), { logger, stepsDeprecationWarning: 'always' }));
        assertSuccess(await convert(makeConfig(), { logger, stepsDeprecationWarning: 'always' }));
        expect(warnings).toEqual([
            stepsDeprecationMessage('my-lump'),
            stepsDeprecationMessage('my-lump'),
        ]);
    });
});
