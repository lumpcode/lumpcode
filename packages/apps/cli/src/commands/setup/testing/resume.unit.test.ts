import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

import * as core from '@lumpcode/core';

import {
    createTempTestDirs,
    execGit,
    initBareRemoteAndCheckout,
    removeTempTestDirs,
} from '../../../utils';
import * as installRunAbortHandlersModule from '../../../utils/installRunAbortHandlers';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import * as runLumpFromLumpNameModule from '../../../utils/runLumpFromLumpName';
import type { RunIndependentLumpExecutionFn } from '../../../utils/runIndependentLumpExecution';
import { killWorkerFixtures, WORKER_PROCESS_FIXTURE, workerSnapshot } from '../../../testing/workerProcessFixture';
import { command, type Injections, type SetupPrompter } from '../main';

const ORIGINAL_PATH = process.env.PATH;
const WORKER_URL = 'https://www.lumpcode.com/docs/start/worker';
const KEEP_PROJECT = { projectName: 'keep-this-name', primaryBranch: 'main' };
const KEEP_STUB = `export default {
  contextListJson: [{ name: 'KEEP', variables: { FILE: 'KEEP.md' } }],
  command: 'cursor',
  workflow: async ({ context, agent }) => {
    await agent.prompt('do not rewrite @' + context.variables.FILE);
  },
};
`;
const EXTRA_LOCAL = { refreshCommand: 'git fetch --all', disabled: false as const };

function defaultPrompter(overrides: Partial<SetupPrompter> = {}): SetupPrompter {
    return {
        confirm: async ({ defaultValue }) => defaultValue,
        select: async ({ choices }) => choices[0]!.value,
        input: async ({ defaultValue }) => defaultValue ?? '',
        pause: async () => {},
        ...overrides,
    };
}

describe('setup resume and dedicated worker', () => {
    let projectRoot: string;
    let remoteDir: string;
    let runSpy: MockInstance<typeof runLumpFromLumpNameModule.runLumpFromLumpName>;
    let independentRunner: Mock<RunIndependentLumpExecutionFn>;
    let globalConfigFolderPath: string;
    let pauses = 0;
    const selects: string[] = [];
    const confirms: string[] = [];
    const inputs: string[] = [];

    beforeEach(async () => {
        ({ projectRoot, remoteDir } = await createTempTestDirs({
            prefix: 'lump-setup-resume-',
            global: false,
            mkdirLocalConfig: false,
        }));
        initBareRemoteAndCheckout({ projectRoot, remoteDir });
        await fs.writeFile(path.join(projectRoot, 'README.md'), '# hi\n');
        await fs.mkdir(path.join(projectRoot, 'src'), { recursive: true });
        await fs.writeFile(path.join(projectRoot, 'src', 'index.ts'), 'export {};\n');
        const binDir = path.join(projectRoot, '.setup-bins');
        await fs.mkdir(binDir, { recursive: true });
        const bin = process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent';
        await fs.writeFile(
            path.join(binDir, bin),
            process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
            process.platform === 'win32' ? undefined : { mode: 0o755 },
        );
        process.env.PATH = `${binDir}${path.delimiter}${ORIGINAL_PATH}`;
        pauses = 0;
        selects.length = 0;
        confirms.length = 0;
        inputs.length = 0;
        vi.spyOn(planLumpFromJsConfigModule, 'planLumpFromJsConfig').mockResolvedValue(
            core.success({
                lumpName: 'myFirstLump',
                valid: true,
                disabled: false,
                discoveryBranch: 'main',
                baseBranch: 'main',
                executionWorkspacePath: projectRoot,
                mode: 'shared',
                workspaceStrategy: 'checkout',
                contexts: [{ name: 'KEEP', variables: { FILE: 'KEEP.md' } }],
                todoContextNames: ['KEEP'],
            }),
        );
        runSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
            core.success({
                skipped: false,
                result: { branchName: 'lump/myFirstLump/KEEP', contextNames: ['KEEP'], contextRunStateList: [] },
            }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
        );
        independentRunner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(
            core.success({
                kind: 'executed' as const,
                lumpExecution: {
                    version: 1 as const,
                    id: 'le-keepkeep00000000',
                    createdAt: '2026-12-15T00:00:00.000Z',
                    trigger: 'run' as const,
                    lumpName: 'myFirstLump',
                    discoveryBranch: 'main',
                    plannedSha: 'abc',
                    baseBranch: 'main',
                    contextNames: ['KEEP'],
                    branchSuffix: 'KEEP',
                },
                result: { status: 'pushed' as const, finishedAt: '2026-12-15T00:01:00.000Z', branch: 'lump/myFirstLump/KEEP' },
                notes: [],
            }),
        );
        globalConfigFolderPath = await fs.mkdtemp(path.join(path.dirname(projectRoot), 'lump-setup-resume-global-'));
        vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers').mockReturnValue(() => {});
        const actualExecAsync = core.execAsync;
        vi.spyOn(core, 'execAsync').mockImplementation(async (cmd, opts) => {
            if (/npx\s+skills\s+add/.test(String(cmd)) || /npm\s+install\s+@lumpcode\//.test(String(cmd))) {
                return core.success({ stdout: '', stderr: '' });
            }
            return actualExecAsync(cmd, opts);
        });
    });

    afterEach(async () => {
        process.env.PATH = ORIGINAL_PATH;
        vi.restoreAllMocks();
        await killWorkerFixtures(globalConfigFolderPath);
        await fs.rm(globalConfigFolderPath, { recursive: true, force: true });
        await removeTempTestDirs({ projectRoot, remoteDir });
    });

    async function seedExisting(input: {
        mode?: 'shared' | 'dedicated';
        local?: boolean;
        lump?: boolean;
    } = {}) {
        const writeLocal = input.local !== false;
        const writeLump = input.lump !== false;
        const mode = input.mode ?? 'dedicated';
        const dir = path.join(projectRoot, '.lumpcode');
        await fs.mkdir(path.join(dir, 'lumps', 'myFirstLump'), { recursive: true });
        await fs.writeFile(path.join(dir, 'project.json'), `${JSON.stringify(KEEP_PROJECT, null, 2)}\n`);
        if (writeLocal) {
            await fs.writeFile(path.join(dir, 'local.json'), `${JSON.stringify({ mode, ...EXTRA_LOCAL }, null, 2)}\n`);
        }
        if (writeLump) {
            await fs.writeFile(
                path.join(dir, 'lumps', 'myFirstLump', 'config.ts'),
                KEEP_STUB,
            );
        }
        execGit('add -- .lumpcode/project.json .lumpcode/lumps', projectRoot);
        execGit('commit -m seed-lumpcode', projectRoot);
    }

    function trackingPrompter(overrides: Partial<SetupPrompter> = {}): SetupPrompter {
        const base = defaultPrompter(overrides);
        return {
            confirm: async (input) => {
                confirms.push(input.message);
                return base.confirm(input);
            },
            select: async (input) => {
                selects.push(input.message);
                return base.select(input);
            },
            input: async (input) => {
                inputs.push(input.message);
                return base.input(input);
            },
            pause: async (input) => {
                pauses += 1;
                return base.pause(input);
            },
        };
    }

    async function runSetup(prompter: SetupPrompter) {
        return command.handlerMaker({
            isInteractive: () => true,
            prompter,
            runIndependentLumpExecution: independentRunner,
            globalConfigFolderPath,
            entryScript: WORKER_PROCESS_FIXTURE,
        } satisfies Injections)({
            options: { projectPath: projectRoot },
            arguments: {},
        });
    }

    it('is a no-op when local.json is valid and a lump already exists', async () => {
        await seedExisting({ mode: 'dedicated' });
        const beforeLocal = await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8');
        const result = await runSetup(trackingPrompter());
        expect(result.success).toBe(true);
        const lumpcode = path.join(projectRoot, '.lumpcode');
        expect(JSON.parse(await fs.readFile(path.join(lumpcode, 'project.json'), 'utf-8'))).toEqual(KEEP_PROJECT);
        expect(await fs.readFile(path.join(lumpcode, 'lumps', 'myFirstLump', 'config.ts'), 'utf-8')).toBe(KEEP_STUB);
        expect(await fs.readFile(path.join(lumpcode, 'local.json'), 'utf-8')).toBe(beforeLocal);
        expect(pauses).toBe(0);
        expect(selects).toEqual([]);
        expect(confirms).toEqual([]);
        expect(inputs).toEqual([]);
        expect(runSpy).not.toHaveBeenCalled();
        expect(await workerSnapshot(globalConfigFolderPath)).toEqual([]);
        expect(result.data.messages.join('\n')).toMatch(/already set up/i);
        expect(result.data.messages.join('\n')).not.toContain(WORKER_URL);
    });

    it('writes local.json and can start a dedicated worker when a lump exists but local.json does not', async () => {
        await seedExisting({ local: false });
        const result = await runSetup(
            trackingPrompter({
                select: async ({ message, choices }) => (/mode/i.test(message) ? 'dedicated' : choices[0]!.value),
            }),
        );
        expect(result.success).toBe(true);
        const local = JSON.parse(
            await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8'),
        ) as Record<string, unknown>;
        expect(local).toMatchObject({ mode: 'dedicated' });
        expect(await fs.readFile(path.join(projectRoot, '.lumpcode', 'lumps', 'myFirstLump', 'config.ts'), 'utf-8')).toBe(KEEP_STUB);
        expect(pauses).toBe(0);
        expect(selects.some((m) => /commit|push/i.test(m))).toBe(false);
        expect(inputs.some((m) => /lump name/i.test(m))).toBe(false);
        expect(confirms.some((m) => /reset|wipe|this checkout/i.test(m))).toBe(true);
        expect(selects.some((m) => /strategy/i.test(m))).toBe(true);
        expect(confirms.some((m) => /worker|running/i.test(m))).toBe(true);
        expect(runSpy).not.toHaveBeenCalled();
        const workers = await workerSnapshot(globalConfigFolderPath);
        expect(workers).toEqual([{ projectName: KEEP_PROJECT.projectName, desired: 'running', supervisors: [expect.any(Number)] }]);
        expect((result.data.data as { startedDaemon?: boolean }).startedDaemon).toBe(true);
        const messages = result.data.messages.join('\n');
        expect(messages).toContain(`(pid ${workers[0]!.supervisors[0]})`);
        expect(messages).toContain('lumpcode worker-status');
        expect(messages).toContain('lumpcode worker-log');
        expect(messages).toContain('lumpcode stop');
    });

    it('merges extra local.json keys when the file exists but is not yet valid', async () => {
        await seedExisting({ local: false });
        await fs.writeFile(
            path.join(projectRoot, '.lumpcode', 'local.json'),
            `${JSON.stringify(EXTRA_LOCAL, null, 2)}\n`,
        );
        const result = await runSetup(
            trackingPrompter({
                select: async ({ message, choices }) => (/mode/i.test(message) ? 'shared' : choices[0]!.value),
            }),
        );
        expect(result.success).toBe(true);
        const local = JSON.parse(
            await fs.readFile(path.join(projectRoot, '.lumpcode', 'local.json'), 'utf-8'),
        ) as Record<string, unknown>;
        expect(local).toMatchObject({ mode: 'shared', ...EXTRA_LOCAL });
        expect(local).not.toHaveProperty('workspaceStrategy');
        expect(local).not.toHaveProperty('maxParallelRun');
        expect(pauses).toBe(0);
        expect(runSpy).not.toHaveBeenCalled();
        expect(await workerSnapshot(globalConfigFolderPath)).toEqual([]);
        expect(result.data.messages.join('\n')).toContain('leave a worker running');
        expect(result.data.messages.join('\n')).toContain(WORKER_URL);
    });

    it('does not count a lump folder with only config.json as an existing config', async () => {
        await seedExisting({ mode: 'dedicated', lump: false });
        const lumpDir = path.join(projectRoot, '.lumpcode', 'lumps', 'myFirstLump');
        const legacy = `${JSON.stringify({ contextListJson: { NAME: '{NAME}.md' } }, null, 2)}\n`;
        await fs.writeFile(path.join(lumpDir, 'config.json'), legacy);

        const result = await runSetup(trackingPrompter());
        expect(result.success, JSON.stringify(result.data)).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).not.toMatch(/already set up/i);
        expect(await fs.readFile(path.join(lumpDir, 'config.ts'), 'utf-8')).toContain('async workflow');
        expect(await fs.readFile(path.join(lumpDir, 'config.json'), 'utf-8')).toBe(legacy);
    });

    it('launches no worker when the dedicated run fails', async () => {
        await seedExisting({ mode: 'dedicated', lump: false });
        independentRunner.mockResolvedValue(core.failure('agent failed'));
        const result = await runSetup(trackingPrompter());
        expect(result.success).toBe(false);
        expect(independentRunner).toHaveBeenCalledTimes(1);
        expect(runSpy).not.toHaveBeenCalled();
        expect(await workerSnapshot(globalConfigFolderPath)).toEqual([]);
    });
});
