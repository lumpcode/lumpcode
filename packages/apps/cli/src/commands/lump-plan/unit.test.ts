import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { LUMP_PLAN_COMMAND_CONFIG_TS } from '../../testing/tsLumpFixtures';
import { command } from './main';
import * as runProjectPreflightModule from '../../utils/runProjectPreflight';
import {
    createIntegrationBranch,
    gitCurrentBranch,
    initBareRemoteAndCheckout,
    writeLocalJson,
    writeMinimalLump,
} from '../../testing';
import { execGit, initLocalGitRepo, createTempTestDirs, removeTempTestDirs } from '../../utils';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { inProcessBranchInspection } from '../../testing/inProcessBranchInspection';

const LUMP_CONFIG_JS = `export default {
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  command: () => ({ executable: 'test-cli', args: [] }),
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
};
`;

describe('lump-plan command', () => {
    let projectRoot: string;
    let localConfigFolderPath: string;
    const globalConfigFolderPath = path.join(os.homedir(), '.lumpcode-test-plan-global');

    beforeEach(async () => {
        projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-plan-cmd-'));
        localConfigFolderPath = path.join(projectRoot, '.lumpcode');
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps', 'my-lump'), { recursive: true });
        await fs.mkdir(globalConfigFolderPath, { recursive: true });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'local.json'), data: { mode: 'dedicated', primaryBranch: 'main' } });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'plan-cmd-test' } });

        initLocalGitRepo({ cwd: projectRoot });

        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'),
            LUMP_CONFIG_JS,
            'utf-8',
        );
    });

    afterEach(async () => {
        await fs.rm(projectRoot, { recursive: true, force: true });
    });

    function makeHandler() {
        return command.handlerMaker({
            projectRoot,
            runBranchInspection: inProcessBranchInspection({ projectRoot }),
            localConfigFolderPath,
            globalConfigFolderPath,
        });
    }

    it('succeeds with validate-only by default', async () => {
        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.valid).toBe(true);
        expect(result.data.messages.some((m) => m.includes('valid'))).toBe(true);
    });

    it('returns contexts with --contexts --json', async () => {
        const result = await makeHandler()({
            options: { contexts: true, json: true },
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.contexts?.[0].name).toBe('alpha');
    });

    it('fails when lump config is missing', async () => {
        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'missing-lump' },
        });
        expect(result.success).toBe(false);
    });

    it('P3 succeeds with config.ts lump and --json', async () => {
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.ts'),
            LUMP_PLAN_COMMAND_CONFIG_TS,
            'utf-8',
        );
        await fs.rm(path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'));

        const result = await makeHandler()({
            options: { json: true },
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.valid).toBe(true);
    });

    it('does not call runProjectPreflight', async () => {
        const spy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');
        await makeHandler()({
            options: {},
            arguments: { lumpName: 'my-lump' },
        });
        expect(spy).not.toHaveBeenCalled();
    });

    it('fails allowlist validation for unlisted discoveryBranch (dedicated)', async () => {
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'local.json'),
            data: {
                mode: 'dedicated',
                primaryBranch: 'main',
                primaryBranches: ['main'],
            },
        });
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'),
            `export default {
  discoveryBranch: 'ver/0.0.9',
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  command: () => ({ executable: 'test-cli', args: [] }),
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
};`,
            'utf-8',
        );

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/discoveryBranch|primaryBranches|ver\/0\.0\.9/i);
    });

    it('succeeds in shared mode when discoveryBranch is unlisted (no allowlist)', async () => {
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'local.json'),
            data: {
                mode: 'shared',
                primaryBranch: 'main',
                primaryBranches: ['main'],
            },
        });
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'),
            `export default {
  discoveryBranch: 'ver/0.0.9',
  getContextListFn: () => [{ name: 'alpha', variables: {} }],
  command: () => ({ executable: 'test-cli', args: [] }),
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
};`,
            'utf-8',
        );

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
    });

    it('plan human output names the next batch without a todoOnly filter line', async () => {
        const result = await makeHandler()({
            options: { plan: true },
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.todoContextNames).toEqual(['alpha']);
        expect(result.data.data?.plan?.contextNames).toEqual(['alpha']);
        expect(result.data.messages.some((line) => line.startsWith('plan branch:'))).toBe(true);
        expect(result.data.messages.some((line) => line.startsWith('todoOnly filter:'))).toBe(false);
    });

    it('prints plan: no todo contexts when the plan batch is empty', async () => {
        await fs.writeFile(
            path.join(localConfigFolderPath, 'lumps', 'my-lump', 'config.js'),
            `export default {
  getContextListFn: () => [],
  command: () => ({ executable: 'test-cli', args: [] }),
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
};
`,
            'utf-8',
        );

        const result = await makeHandler()({
            options: { plan: true },
            arguments: { lumpName: 'my-lump' },
        });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain('plan: no todo contexts');
        expect(result.data.messages.some((line) => line.startsWith('plan branch:'))).toBe(false);
        expect(result.data.data?.plan).toEqual({
            contextNames: [],
            branchName: '',
        });
    });

    it('leaves checkout branch unchanged', async () => {
        const before = gitCurrentBranch(projectRoot);
        await makeHandler()({
            options: { contexts: true },
            arguments: { lumpName: 'my-lump' },
        });
        expect(gitCurrentBranch(projectRoot)).toBe(before);
    });
});

/**
 * dynamic-discovery-branch F1–F4.
 * Skipped until lump-plan wires discoveryBranch resolution (mirrors run C1–C4).
 * Fixture default branch is `main`.
 */
describe('lump-plan command — dynamic-discovery-branch (F*)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let localConfigFolderPath: string;
    const globalConfigFolderPath = path.join(os.homedir(), '.lumpcode-test-plan-ddb-global');

    beforeEach(async () => {
        ({ projectRoot, remoteDir, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-plan-ddb-', global: false }));
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await fs.mkdir(globalConfigFolderPath, { recursive: true });
        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'project.json'),
            data: { projectName: 'plan-ddb-test' },
        });
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir });
    });

    function makeHandler() {
        return command.handlerMaker({
            projectRoot,
            runBranchInspection: inProcessBranchInspection({ projectRoot }),
            localConfigFolderPath,
            globalConfigFolderPath,
        });
    }

    async function setupMultiRuleDedicated() {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'feature/*'],
        });
        await writeMinimalLump(projectRoot, 'multi', {
            discoveryBranches: ['main', 'feature/*'],
        });
        execGit('add -A', projectRoot);
        execGit('commit -m "multi lump"', projectRoot);
        execGit('push origin main', projectRoot);
    }

    it('F1: flagless multi-rule lump succeeds with first exact discovery', async () => {
        await setupMultiRuleDedicated();
        const preflightSpy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.valid).toBe(true);
        expect(preflightSpy).not.toHaveBeenCalled();
    });

    it('F2: pattern-only lump without flag fails with --discoveryBranch hint', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'feature/*'],
        });
        await writeMinimalLump(projectRoot, 'patternOnly', { discoveryBranch: 'feature/*' });
        const preflightSpy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'patternOnly' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/--discoveryBranch/);
        expect(preflightSpy).not.toHaveBeenCalled();
    });

    it('F3: discoveryBranch feature/a option succeeds for multi-rule lump', async () => {
        await setupMultiRuleDedicated();
        await createIntegrationBranch({ projectRoot, remoteDir, branchName: 'feature/a' });

        const result = await makeHandler()({
            options: { discoveryBranch: 'feature/a' } as Record<string, unknown>,
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.valid).toBe(true);
    });

    it('F4: discoveryBranch feature/* option fails (concrete-only)', async () => {
        await setupMultiRuleDedicated();

        const result = await makeHandler()({
            options: { discoveryBranch: 'feature/*' } as Record<string, unknown>,
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/concrete|pattern|discoveryBranch/i);
    });

    it('dedicated mode reads through the branch discovery inspection, redirected to the lump discovery branch', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'ver/0.0.9'] });
        await writeMinimalLump(projectRoot, 'releaseLine', { discoveryBranch: 'ver/0.0.9', baseBranch: 'ver/0.0.9' });
        const runner = inProcessBranchInspection({ projectRoot });

        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runBranchInspection: runner })({
            options: { json: true },
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.discoveryBranch).toBe('ver/0.0.9');
        expect(runner.calls.map((call) => [call.branch, call.explicitBranch])).toEqual([
            ['main', false],
            ['ver/0.0.9', true],
        ]);
        expect(runner.calls[0]?.read).toEqual({ kind: 'plan', depth: 'validate' });
    });

    it('dedicated mode passes --discoveryBranch as an explicit branch', async () => {
        await setupMultiRuleDedicated();
        const runner = inProcessBranchInspection({ projectRoot });

        await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runBranchInspection: runner })({
            options: { discoveryBranch: 'feature/a', contexts: true, todoOnly: true, contextName: 'README' } as Record<string, unknown>,
            arguments: { lumpName: 'multi' },
        });

        expect(runner.calls[0]).toMatchObject({
            branch: 'feature/a',
            explicitBranch: true,
            read: { kind: 'plan', depth: 'contexts', todoOnly: true, contextName: 'README' },
        });
    });

    it('shared mode plans the current tree, without the branch discovery inspection', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'sharedLump');
        const runner = inProcessBranchInspection({ projectRoot });

        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runBranchInspection: runner })({
            options: {},
            arguments: { lumpName: 'sharedLump' },
        });

        expect(result.success).toBe(true);
        expect(runner.calls).toHaveLength(0);
    });
});

