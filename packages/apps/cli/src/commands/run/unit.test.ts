import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@lumpcode/core';

import {
    assertCheckoutBranch,
    createIntegrationBranch,
    gitCurrentBranch,
    initBareRemoteAndCheckout,
    writeLocalJson,
    writeMinimalLump,
} from '../../testing';
import { gitCommitAllAndPush } from '../../utils/gitCommitAllAndPush';
import * as commitSharedRunReviewModule from '../../utils/commitSharedRunReview';
import * as installRunAbortHandlersModule from '../../utils/installRunAbortHandlers';
import * as promptSharedRunReviewModule from '../../utils/promptSharedRunReview';
import * as runProjectPreflightModule from '../../utils/runProjectPreflight';
import * as retainLumpcodeLogsModule from '../../utils/retainLumpcodeLogs';
import * as runLumpFromLumpNameModule from '../../utils/runLumpFromLumpName';
import { JSON_LUMP_CONFIG_REMOVED } from '../../utils/getJsConfigFromLumpName';
import { command } from './main';
import { createTempTestDirs, removeTempTestDirs } from '../../utils';
import { CLI_VERSION, createFakeLumpcodeLibrary, withLumpcodeLibraryDir } from '../../testing/authoringLibraryFixtures';
import { writeJsonFile } from '../../utils/writeJsonFile';

vi.mock('@lumpcode/core', async () => {
    const actual = await vi.importActual<typeof core>('@lumpcode/core');
    return {
        ...actual,
        runLump: vi.fn(),
    };
});

describe('run command — multi discovery branches', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-cmd-' }));

        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-cmd-test' } });
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: {
                    branchName: 'lump/run-cmd-test/README',
                    contextNames: ['README'],
                    contextRunStateList: [],
                },
            } as unknown as core.RunLumpOutput),
        );
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    function makeHandler() {
        return command.handlerMaker({
            projectRoot,
            localConfigFolderPath,
            globalConfigFolderPath,
        });
    }

    async function setupMultiBranchLocal() {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'ver/0.0.9'],
        });
        await writeMinimalLump(projectRoot, 'releaseLine', {
            discoveryBranch: 'ver/0.0.9',
            baseBranch: 'ver/0.0.9',
        });
        gitCommitAllAndPush({ cwd: projectRoot, message: 'main lump' });
        await createIntegrationBranch({
            projectRoot,
            remoteDir,
            branchName: 'ver/0.0.9',
            extraFiles: { 'RELEASE_ONLY.txt': 'release\n' },
        });
    }

    it('fails before pre-flight when lump config is missing on current checkout', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'ver/0.0.9'],
        });
        await createIntegrationBranch({
            projectRoot,
            remoteDir,
            branchName: 'ver/0.0.9',
            lumpSpecs: [{
                name: 'releaseLine',
                configOverrides: { discoveryBranch: 'ver/0.0.9', baseBranch: 'ver/0.0.9' },
            }],
        });
        const preflightSpy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/not found|releaseLine/i);
        expect(preflightSpy).not.toHaveBeenCalled();
    });

    it('fails a JSON-only lump with the removal message before pre-flight', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main' });
        const lumpDir = path.join(localConfigFolderPath, 'lumps', 'legacy');
        await fs.mkdir(lumpDir, { recursive: true });
        await writeJsonFile({ filePath: path.join(lumpDir, 'config.json'), data: { contextListJson: { NAME: '{NAME}.md' } } });
        const preflightSpy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');

        const result = await makeHandler()({ options: { json: true }, arguments: { lumpName: 'legacy' } });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain(JSON_LUMP_CONFIG_REMOVED);
        expect(preflightSpy).not.toHaveBeenCalled();
    });

    it('fails before pre-flight when discoveryBranch is unlisted in dedicated mode', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main'],
        });
        await writeMinimalLump(projectRoot, 'legacyLine', { discoveryBranch: 'ver/0.0.7' });
        const preflightSpy = vi.spyOn(runProjectPreflightModule, 'runProjectPreflight');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'legacyLine' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/discoveryBranch|primaryBranches|ver\/0\.0\.7/i);
        expect(preflightSpy).not.toHaveBeenCalled();
    });

    it('pre-flights to lump resolvedBaseBranch and succeeds when lump declares ver/0.0.9', async () => {
        await setupMultiBranchLocal();
        assertCheckoutBranch(projectRoot, 'main');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(gitCurrentBranch(projectRoot)).toBe('main');
    });

    it('calls retainLumpcodeLogs once before the lump starts', async () => {
        await setupMultiBranchLocal();
        const retainSpy = vi.spyOn(retainLumpcodeLogsModule, 'retainLumpcodeLogs');
        const runSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        expect(retainSpy).toHaveBeenCalledTimes(1);
        expect(retainSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                projectRoot,
                projectName: 'run-cmd-test',
                globalConfigFolderPath,
            }),
        );
        expect(retainSpy.mock.invocationCallOrder[0]).toBeLessThan(runSpy.mock.invocationCallOrder[0]!);
    });

    it('warns when log retention fails and still runs the lump', async () => {
        await setupMultiBranchLocal();
        vi.spyOn(retainLumpcodeLogsModule, 'retainLumpcodeLogs').mockResolvedValue(
            core.failure('disk full'),
        );
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const runSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        expect(runSpy).toHaveBeenCalled();
        expect(warnSpy.mock.calls.some((call) => String(call[0]).includes('log retention failed'))).toBe(
            true,
        );
    });

    it('loads config in phase 1 before calling runLumpFromJsConfig', async () => {
        await setupMultiBranchLocal();
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                sourceProjectRoot: projectRoot,
                lumpName: 'releaseLine',
                effectiveDiscoveryBranch: 'ver/0.0.9',
                liveStepWrite: expect.any(Function),
            }),
        );
    });

    it('passes --contextName through to the lump run', async () => {
        await setupMultiBranchLocal();
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        await makeHandler()({
            options: { contextName: ' README ' },
            arguments: { lumpName: 'releaseLine' },
        });

        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({ contextName: 'README' }),
        );
        expect(vi.mocked(core.runLump)).toHaveBeenCalledWith(
            expect.objectContaining({ contextName: 'README' }),
        );
    });

    it('streams step output to stdout and does not create a transcript file', async () => {
        await setupMultiBranchLocal();
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');
        await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });
        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({ liveStepWrite: expect.any(Function) }),
        );
        await expect(fs.access(path.join(projectRoot, '.lumpcode', 'lumps', 'releaseLine', 'transcripts'))).rejects.toThrow();
    });

    it('pre-flights to resolvedBaseBranch for LUMP-SPLIT (discovery on main, execution on ver/0.0.9)', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
            primaryBranches: ['main', 'ver/0.0.9'],
        });
        await writeMinimalLump(projectRoot, 'splitLine', {
            discoveryBranch: 'main',
            baseBranch: 'ver/0.0.9',
        });
        await createIntegrationBranch({ projectRoot, remoteDir, branchName: 'ver/0.0.9' });

        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');
        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'splitLine' },
        });

        expect(result.success).toBe(true);
        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                lumpName: 'splitLine',
                sourceProjectRoot: projectRoot,
            }),
        );
    });

    it('shared mode proceeds when discoveryBranch is unlisted (no allowlist)', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'shared',
            primaryBranch: 'main',
            primaryBranches: ['main'],
        });
        await writeMinimalLump(projectRoot, 'legacyLine', { discoveryBranch: 'ver/0.0.7' });

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'legacyLine' },
        });

        expect(result.success).toBe(true);
    });

    it('shared mode leaves source checkout on main after run', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'shared',
            primaryBranch: 'main',
            primaryBranches: ['main', 'ver/0.0.9'],
        });
        await createIntegrationBranch({
            projectRoot,
            remoteDir,
            branchName: 'ver/0.0.9',
        });
        await writeMinimalLump(projectRoot, 'releaseLine', {
            discoveryBranch: 'ver/0.0.9',
            baseBranch: 'ver/0.0.9',
        });

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        expect(gitCurrentBranch(projectRoot)).toBe('main');
    });
});

/**
 * dynamic-discovery-branch C1–C5.
 * Skipped until glob discovery rules and concrete flag binding land.
 * Fixture default branch is `main`.
 */
describe('run command — dynamic-discovery-branch (C*)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-ddb-' }));

        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'project.json'),
            data: { projectName: 'run-ddb-test' },
        });
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: {
                    branchName: 'lump/run-ddb-test/README',
                    contextNames: ['README'],
                    contextRunStateList: [],
                },
            } as unknown as core.RunLumpOutput),
        );
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    function makeHandler() {
        return command.handlerMaker({
            projectRoot,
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
        gitCommitAllAndPush({ cwd: projectRoot, message: 'multi lump' });
    }

    it('C1: flagless multi-rule lump uses first exact discovery (main)', async () => {
        await setupMultiRuleDedicated();
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(true);
        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                lumpName: 'multi',
                effectiveDiscoveryBranch: 'main',
            }),
        );
    });

    it('C2: pattern-only lump without flag fails before preflight', async () => {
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

    it('C3: --discoveryBranch feature/a reaches runLumpFromLumpName with concrete discovery', async () => {
        await setupMultiRuleDedicated();
        await createIntegrationBranch({ projectRoot, remoteDir, branchName: 'feature/a' });
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await makeHandler()({
            options: { discoveryBranch: 'feature/a' },
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(true);
        expect(runLumpSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                lumpName: 'multi',
                effectiveDiscoveryBranch: 'feature/a',
            }),
        );
    });

    it('C4: --discoveryBranch feature/* fails (concrete-only flag)', async () => {
        await setupMultiRuleDedicated();

        const result = await makeHandler()({
            options: { discoveryBranch: 'feature/*' },
            arguments: { lumpName: 'multi' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/concrete|pattern|discoveryBranch/i);
    });

    it('C5: shared mode warn-and-ignores flag; does not fail for unlisted discovery', async () => {
        await writeLocalJson(localConfigFolderPath, {
            mode: 'shared',
            primaryBranch: 'main',
            primaryBranches: ['main'],
        });
        await writeMinimalLump(projectRoot, 'legacyLine', { discoveryBranch: 'ver/0.0.7' });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            const result = await makeHandler()({
                options: { discoveryBranch: 'feature/a' },
                arguments: { lumpName: 'legacyLine' },
            });

            expect(result.success).toBe(true);
            const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls].map((c) => String(c[0])).join('\n');
            expect(logged).toMatch(/discoveryBranch|ignored|shared/i);
        } finally {
            logSpy.mockRestore();
            warnSpy.mockRestore();
        }
    });
});

describe('run command abort signal wiring (W2)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-signal-' }));

        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'project.json'),
            data: { projectName: 'run-signal-test' },
        });
        await writeLocalJson(localConfigFolderPath, {
            mode: 'dedicated',
            primaryBranch: 'main',
        });
        await writeMinimalLump(projectRoot, 'signalLump');
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    it('W2: run handler passes a live AbortSignal into runLumpFromLumpName', async () => {
        const spy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
            core.success({
                skipped: false,
                result: {
                    branchName: 'lump/signalLump/ctx',
                    contextNames: ['ctx'],
                    contextRunStateList: [],
                },
            }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
        );

        const handle = command.handlerMaker({
            projectRoot,
            localConfigFolderPath,
            globalConfigFolderPath,
        });
        const result = await handle({
            options: {},
            arguments: { lumpName: 'signalLump' },
        });

        expect(result.success).toBe(true);
        expect(spy).toHaveBeenCalled();
        const callArg = spy.mock.calls[0]?.[0] as { signal?: AbortSignal };
        expect(callArg.signal).toBeInstanceOf(AbortSignal);
        expect(callArg.signal?.aborted).toBe(false);
        expect(
            (callArg as { daemonRunTelemetry?: unknown }).daemonRunTelemetry,
        ).toBeUndefined();
    });
});

describe('run command — shared run review (shared-run-review)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-review-' }));

        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({
            filePath: path.join(localConfigFolderPath, 'project.json'),
            data: { projectName: 'run-review-test' },
        });
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'reviewLump');
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    function makeHandler() {
        return command.handlerMaker({
            projectRoot,
            localConfigFolderPath,
            globalConfigFolderPath,
        });
    }

    function walkedRun() {
        return core.success({
            skipped: false,
            result: {
                branchName: 'make-my-new-lump',
                contextNames: ['ctxA', 'ctxB'],
                contextRunStateList: [],
            },
        }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>;
    }

    it('prompts after a successful walk once abort handlers are disposed', async () => {
        const dispose = vi.fn();
        vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers').mockReturnValue(dispose);
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(walkedRun());
        const promptSpy = vi.spyOn(promptSharedRunReviewModule, 'promptSharedRunReview').mockImplementation(async () => {
            expect(dispose).toHaveBeenCalled();
            return core.success('exit');
        });
        const commitSpy = vi.spyOn(commitSharedRunReviewModule, 'commitSharedRunReview');

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'reviewLump' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain('SUCCESS: Lump run successfully');
        expect(promptSpy).toHaveBeenCalledWith(expect.objectContaining({
            json: false,
            stdin: process.stdin,
            stdout: process.stdout,
        }));
        expect(commitSpy).not.toHaveBeenCalled();
    });

    it('does not prompt when the run was skipped or contextNames is empty', async () => {
        const promptSpy = vi.spyOn(promptSharedRunReviewModule, 'promptSharedRunReview');
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
            core.success({
                skipped: true,
                reason: 'disabled',
                reasonDetail: 'lump disabled',
            }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
        );

        const skipped = await makeHandler()({
            options: {},
            arguments: { lumpName: 'reviewLump' },
        });
        expect(skipped.success).toBe(true);
        expect(promptSpy).not.toHaveBeenCalled();

        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(
            core.success({
                skipped: false,
                result: { branchName: 'make-my-new-lump', contextNames: [], contextRunStateList: [] },
            }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>,
        );
        const empty = await makeHandler()({
            options: {},
            arguments: { lumpName: 'reviewLump' },
        });
        expect(empty.success).toBe(true);
        expect(promptSpy).not.toHaveBeenCalled();
    });

    it('--json succeeds without committing', async () => {
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(walkedRun());
        vi.spyOn(promptSharedRunReviewModule, 'promptSharedRunReview').mockResolvedValue(core.success('exit'));
        const commitSpy = vi.spyOn(commitSharedRunReviewModule, 'commitSharedRunReview');

        const result = await makeHandler()({
            options: { json: true },
            arguments: { lumpName: 'reviewLump' },
        });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain('SUCCESS: Lump run successfully');
        expect(commitSpy).not.toHaveBeenCalled();
    });

    it('returns sharedRunCommitFailed without SUCCESS when c commit fails', async () => {
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(walkedRun());
        vi.spyOn(promptSharedRunReviewModule, 'promptSharedRunReview').mockResolvedValue(core.success('commit'));
        vi.spyOn(commitSharedRunReviewModule, 'commitSharedRunReview').mockResolvedValue(
            core.failure({ code: 'sharedRunCommitFailed', message: 'fatal: hook failed' }),
        );

        const result = await makeHandler()({
            options: {},
            arguments: { lumpName: 'reviewLump' },
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toMatch(/fatal: hook failed/);
        expect(JSON.stringify(result.data)).toContain('sharedRunCommitFailed');
        expect(result.data.messages.join(' ')).not.toMatch(/SUCCESS: Lump run successfully/);
    });
});

describe('run command — authoring types (cli-bundled-authoring-packages)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-types-' }));
        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-types-test' } });
        await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'typed');
        gitCommitAllAndPush({ cwd: projectRoot, message: 'lump' });
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: { branchName: 'lump/typed/README', contextNames: ['README'], contextRunStateList: [] },
            } as unknown as core.RunLumpOutput),
        );
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    it('RT1 rewrites a stale .lumpcode/.types/ from LUMPCODE_LIBRARY_DIR (lumpcode upgraded, only run used)', async () => {
        const { libraryDir } = await createFakeLumpcodeLibrary({
            parentDir: path.join(globalConfigFolderPath, 'npm-global'),
            version: '0.0.9',
        });
        const typesDir = path.join(projectRoot, '.lumpcode', '.types');
        const stale = path.join(typesDir, 'lumpcode', 'stale.d.ts');
        await fs.mkdir(path.dirname(stale), { recursive: true });
        await fs.writeFile(stale, 'export {};\n', 'utf-8');
        await fs.writeFile(path.join(typesDir, '.version'), '0.0.0-older-cli\n', 'utf-8');

        await withLumpcodeLibraryDir(libraryDir, async () => {
            await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath })({
                options: {},
                arguments: { lumpName: 'typed' },
            });
        });

        expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
        await expect(fs.access(stale)).rejects.toThrow();
        await expect(fs.access(path.join(typesDir, 'lumpcode', 'package.json'))).resolves.toBeUndefined();
    });
});
