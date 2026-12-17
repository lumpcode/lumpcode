import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { GetContextListFn } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import { agentCommandOf, seedGlobalConfigFixture, stubWorkflow } from './testing/testHelpers';
import { jsConfigToRunLumpInput } from './main';

const FIXTURES_DIR = path.resolve(__dirname, '__fixtures__');
const LOCAL_CONFIG_PATH = path.join(FIXTURES_DIR, 'local-config');
const DEFAULT_TEST_WORKSPACE = path.join('/tmp', 'project');
const DEFAULT_TEST_PROJECT_BASE_BRANCH = 'main';

const stubGetContextListFn: GetContextListFn = () => [{ name: 'ctx1', variables: { FILE: 'a.ts' } }];

const commandFnCallArgs = {
    context: { name: 'ctx', variables: {} },
    prompt: 'test',
    stepIndex: 0,
    contextRunState: {},
    lumpVariables: {},
    projectRoot: '/tmp',
    workspacePath: '/tmp',
} as const;

function makeConfig(overrides: Partial<LumpJsConfig> = {}): LumpJsConfig {
    return {
        getContextListFn: stubGetContextListFn,
        workflow: stubWorkflow,
        ...overrides,
    } as LumpJsConfig;
}

async function resolveWithFixtures(
    configOverrides: Partial<LumpJsConfig>,
    opts: { lumpName?: string } = {},
) {
    return jsConfigToRunLumpInput({
        config: makeConfig(configOverrides),
        lumpName: opts.lumpName ?? 'my-lump',
        localConfigFolderPath: LOCAL_CONFIG_PATH,
        globalConfigFolderPath: await seedGlobalConfigFixture(),
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: DEFAULT_TEST_WORKSPACE,
    });
}

function assertSuccess<T>(result: { success: true; data: T } | { success: false; data: string }): T {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('unreachable');
    return result.data;
}

describe('jsConfigToRunLumpInput TypeScript file-backed hooks', () => {
    it('J5 should load command module backed by local .ts command file through a workflow', async () => {
        const data = assertSuccess(await resolveWithFixtures({ command: 'test-agent' }));
        const commandFn = await agentCommandOf(data);
        expect((await commandFn(commandFnCallArgs))?.executable).toBe('local-agent');
    });

});
