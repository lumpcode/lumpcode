import { execSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, onTestFinished } from 'vitest';

import { sourceContexts } from '@lumpcode/core';
import type { AgentCommandFn, AgentResult, Context, LumpTrigger, RunLumpInput, WorkflowFn } from '@lumpcode/core';

import type { GetContextListFn, LocalConfig, LumpJsConfig } from '../../../types';
import { initLocalGitRepo } from '../../initLocalGitRepo';
import { jsConfigToRunLumpInput } from '../main';

export const FIXTURES_DIR = path.resolve(__dirname, '..', '__fixtures__');
export const LOCAL_CONFIG_PATH = path.join(FIXTURES_DIR, 'local-config');
export const GLOBAL_CONFIG_PATH = path.join(FIXTURES_DIR, 'global-config');

export const DEFAULT_TEST_LOCAL_CONFIG = path.join('/tmp', 'project', '.lumpcode');
export const DEFAULT_TEST_GLOBAL_CONFIG = path.join('/tmp', 'project', '.lumpcode-global-fixture');
export const DEFAULT_TEST_WORKSPACE = path.join('/tmp', 'project');
export const DEFAULT_TEST_PROJECT_BASE_BRANCH = 'main';

export const stubCommandFn: AgentCommandFn = () => ({ executable: 'test-cli', args: ['-p'] });
export const stubGetContextListFn: GetContextListFn = () => [{ name: 'ctx1', variables: { FILE: 'a.ts' } }];
export const stubWorkflow: WorkflowFn = async () => ({ message: 'done' });

export function initTestGitRepo(projectRoot: string) {
    execSync(
        'git init && git config user.email "test@test.com" && git config user.name "Test" && git commit --allow-empty -m "init"',
        { cwd: projectRoot, stdio: 'pipe' },
    );
}

export function makeConfig(overrides: Partial<LumpJsConfig> = {}): LumpJsConfig {
    return {
        getContextListFn: stubGetContextListFn,
        workflow: stubWorkflow,
        ...overrides,
    } as LumpJsConfig;
}

export function resolveJsConf(
    configOverrides: Partial<LumpJsConfig>,
    opts: {
        lumpName?: string;
        localConfigFolderPath?: string;
        globalConfigFolderPath?: string;
        projectBaseBranch?: string;
        executionWorkspacePath?: string;
        trigger?: 'cron' | 'run';
        branchSuffix?: string;
        executionWorktreePath?: string;
        /** Post-impl: concrete discovery branch bound before author context source + baseBranch resolve. */
        effectiveDiscoveryBranch?: string;
        /** Post-impl: plan path skips composing post workspace hooks. */
        skipPostWorkspaceHooks?: boolean;
        localConfig?: LocalConfig;
    } = {},
) {
    const {
        effectiveDiscoveryBranch,
        skipPostWorkspaceHooks,
        localConfig,
        ...restOpts
    } = opts;
    return jsConfigToRunLumpInput({
        config: makeConfig(configOverrides),
        lumpName: restOpts.lumpName ?? 'my-lump',
        localConfigFolderPath: restOpts.localConfigFolderPath ?? DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: restOpts.globalConfigFolderPath ?? DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: restOpts.projectBaseBranch ?? DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: restOpts.executionWorkspacePath ?? DEFAULT_TEST_WORKSPACE,
        ...(restOpts.trigger !== undefined ? { trigger: restOpts.trigger } : {}),
        ...(restOpts.branchSuffix !== undefined ? { branchSuffix: restOpts.branchSuffix } : {}),
        ...(restOpts.executionWorktreePath !== undefined ? { executionWorktreePath: restOpts.executionWorktreePath } : {}),
        ...(effectiveDiscoveryBranch !== undefined ? { effectiveDiscoveryBranch } : {}),
        ...(skipPostWorkspaceHooks !== undefined ? { skipPostWorkspaceHooks } : {}),
        ...(localConfig !== undefined ? { localConfig } : {}),
    } as Parameters<typeof jsConfigToRunLumpInput>[0] & {
        effectiveDiscoveryBranch?: string;
        skipPostWorkspaceHooks?: boolean;
    });
}

/** Copy the committed global-config fixture to a temp dir so preset install cannot write into the repo. */
export async function seedGlobalConfigFixture(): Promise<string> {
    const dest = await mkdtemp(path.join(tmpdir(), 'lumpcode-global-config-'));
    await cp(GLOBAL_CONFIG_PATH, dest, { recursive: true });
    onTestFinished(() => rm(dest, { recursive: true, force: true }));
    return dest;
}

export async function resolveWithFixtures(
    configOverrides: Partial<LumpJsConfig>,
    opts: { lumpName?: string } = {},
) {
    return resolveJsConf(configOverrides, {
        ...opts,
        localConfigFolderPath: LOCAL_CONFIG_PATH,
        globalConfigFolderPath: await seedGlobalConfigFixture(),
    });
}

export const commandFnCallArgs = {
    context: { name: 'ctx', variables: {} },
    prompt: 'test',
    stepIndex: 0,
    lumpVariables: {},
    projectRoot: '/tmp',
    workspacePath: '/tmp',
} as const;

/** One `agent.prompt` through the resolved `createAgent`: returns the command the agent loaded. */
export async function agentCommandOf(input: RunLumpInput): Promise<AgentCommandFn> {
    let loaded: AgentCommandFn | undefined;
    const agent = input.createAgent!({
        context: { name: 'ctx', variables: {} },
        lumpVariables: {},
        projectRoot: '/tmp',
        workspacePath: '/tmp',
        runAgentCall: async ({ commandFn }) => {
            loaded = commandFn;
            return {} as AgentResult;
        },
    });
    await agent.prompt('Hi');
    return loaded!;
}

export function assertSuccess<T>(result: { success: true; data: T } | { success: false; data: string }): T {
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('unreachable');
    return result.data;
}

export function assertFailure(
    result: { success: true; data: unknown } | { success: false; data: string },
    expected: string,
): void {
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data).toBe(expected);
}

/** A git repo under os.tmpdir() holding `files` (untracked: `files()` lists them), removed after the test. */
export async function makeGitProject(files: Record<string, string> = {}): Promise<string> {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'lump-contexts-'));
    onTestFinished(() => rm(projectRoot, { recursive: true, force: true }));
    for (const [rel, contents] of Object.entries(files)) {
        const abs = path.join(projectRoot, rel);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, contents);
    }
    initLocalGitRepo({ cwd: projectRoot });
    return projectRoot;
}

/** RunLumpInput after the contexts impl: `contexts` and the concrete `discoveryBranch`. */
export type RunLumpInputWithContexts = RunLumpInput & { contexts?: unknown; discoveryBranch?: string };

/** Sources `RunLumpInput.contexts` the way core does (`sourceContexts`), on a real tree. Throws on a failure. */
export async function sourcedContexts(
    input: RunLumpInput,
    opts: { projectRoot: string; trigger?: LumpTrigger },
): Promise<Context[]> {
    const { contexts, discoveryBranch } = input as RunLumpInputWithContexts;
    const result = await sourceContexts({
        contexts,
        projectRoot: opts.projectRoot,
        discoveryBranch: discoveryBranch ?? input.baseBranch,
        lumpVariables: input.lumpVariables ?? {},
        trigger: opts.trigger ?? input.trigger ?? 'run',
    });
    if (!result.success) throw new Error(result.data);
    return result.data;
}
