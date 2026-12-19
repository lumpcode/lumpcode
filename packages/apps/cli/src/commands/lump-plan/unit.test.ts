import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { LUMP_PLAN_COMMAND_CONFIG_TS } from '../../testing/tsLumpFixtures';
import { command } from './main';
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
  contexts: [{ name: 'alpha', variables: {} }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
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
  contexts: [{ name: 'alpha', variables: {} }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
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
  contexts: [{ name: 'alpha', variables: {} }],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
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
  contexts: [],
  agent: { command: { command: () => ({ executable: 'test-cli', args: [] }) } },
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

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.data?.valid).toBe(true);
    });

    it('F2: pattern-only lump without flag fails with --discoveryBranch hint', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'feature/*'],
        });
        await writeMinimalLump(projectRoot, 'patternOnly', { discoveryBranch: 'feature/*' });

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'patternOnly' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/--discoveryBranch/);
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

    describe('the resolved agent (agent-config)', () => {
        const lumpDir = () => path.join(localConfigFolderPath, 'lumps', 'my-lump');

        beforeEach(async () => {
            await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main' });
        });

        async function writeLump(agentSource: string, header = ''): Promise<void> {
            await fs.mkdir(lumpDir(), { recursive: true });
            await fs.writeFile(path.join(lumpDir(), 'config.js'), `${header}export default {
  contexts: [{ name: 'alpha', variables: {} }],
  ${agentSource}
  async workflow({ agent }) {
    await agent.prompt('hello');
  },
};
`, 'utf-8');
        }

        async function plan(options: Record<string, unknown>) {
            const result = await makeHandler()({ options, arguments: { lumpName: 'my-lump' } });
            expect(result.success, result.success ? '' : result.data.messages.join('\n')).toBe(true);
            if (!result.success) throw new Error('unreachable');
            return result.data;
        }

        function lineAfterDisabled(messages: string[]): string | undefined {
            const lines = messages.flatMap((message) => message.split('\n'));
            return lines[lines.findIndex((line) => line.startsWith('disabled: ')) + 1];
        }

        it('prints agent: <tag> (model m) after disabled, from project command and the lump model', async () => {
            await writeJsonFile({
                filePath: path.join(localConfigFolderPath, 'project.json'),
                data: { projectName: 'plan-cmd-test', command: 'claude-code' },
            });
            await writeLump(`agent: { model: 'm' },`);

            expect(lineAfterDisabled((await plan({})).messages)).toBe('agent: claude-code (model m)');
            expect((await plan({ json: true })).data?.agent).toEqual({ command: 'claude-code', model: 'm' });
        });

        it('prints agent: imported module for a module, and --json gives module: true', async () => {
            await fs.mkdir(path.join(lumpDir(), 'agents'), { recursive: true });
            await fs.writeFile(
                path.join(lumpDir(), 'agents', 'my-agent.js'),
                `export const command = () => ({ executable: 'my-agent', args: [] });\n`,
                'utf-8',
            );
            await writeLump(
                `agent: { command: myAgent, extraArgs: ['--x'], options: { tier: 'a' } },`,
                `import * as myAgent from './agents/my-agent.js';\n`,
            );

            expect(lineAfterDisabled((await plan({})).messages)).toBe('agent: imported module');
            expect((await plan({ json: true })).data?.agent).toEqual({
                module: true,
                extraArgs: ['--x'],
                options: { tier: 'a' },
            });
        });

        it('returns the same agent in shared mode, without the discovery child', async () => {
            await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
            await writeLump(`agent: { command: 'claude-code', model: 'm' },`);

            expect((await plan({ json: true })).data?.agent).toEqual({ command: 'claude-code', model: 'm' });
        });

        it('fails a lump that still sets command with the removed-fields line', async () => {
            await writeLump(`command: 'claude-code',`);

            const result = await makeHandler()({ options: {}, arguments: { lumpName: 'my-lump' } });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages.join('\n')).toContain(
                'Lump fields removed in 0.12.0: command (agent: { command }).',
            );
        });
    });
});
