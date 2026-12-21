import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@lumpcode/core';

import {
    createIntegrationBranch,
    gitCurrentBranch,
    initBareRemoteAndCheckout,
    writeLocalJson,
    writeMinimalLump,
} from '../../testing';
import * as commitSharedRunReviewModule from '../../utils/commitSharedRunReview';
import * as installRunAbortHandlersModule from '../../utils/installRunAbortHandlers';
import * as promptSharedRunReviewModule from '../../utils/promptSharedRunReview';
import * as getJsConfigFromLumpNameModule from '../../utils/getJsConfigFromLumpName';
import * as retainLumpcodeLogsModule from '../../utils/retainLumpcodeLogs';
import * as runLumpFromLumpNameModule from '../../utils/runLumpFromLumpName';
import { JSON_LUMP_CONFIG_REMOVED } from '../../utils/getJsConfigFromLumpName';
import { command } from './main';
import { createTempTestDirs, execGit, removeTempTestDirs, type RunIndependentLumpExecutionFn } from '../../utils';
import type { LumpExecutionResult } from '../../types/LumpExecution';
import { CLI_VERSION, createFakeLumpcodeLibrary, withLumpcodeLibraryDir } from '../../testing/authoringLibraryFixtures';
import { writeJsonFile } from '../../utils/writeJsonFile';

vi.mock('@lumpcode/core', async () => {
    const actual = await vi.importActual<typeof core>('@lumpcode/core');
    return {
        ...actual,
        runLump: vi.fn(),
    };
});

describe('run command — dedicated mode (independent-run)', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-cmd-' }));
        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-cmd-test' } });
        await writeLocalJson(localConfigFolderPath, { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'ver/0.0.9'] });
        await writeMinimalLump(projectRoot, 'releaseLine', { discoveryBranch: 'ver/0.0.9', baseBranch: 'ver/0.0.9' });
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    const lumpExecution = {
        version: 1 as const,
        id: 'le-abcdefgh12345678',
        createdAt: '2026-12-15T00:00:00.000Z',
        trigger: 'run' as const,
        lumpName: 'releaseLine',
        discoveryBranch: 'ver/0.0.9',
        plannedSha: 'abc',
        baseBranch: 'ver/0.0.9',
        contextNames: ['README'],
        branchSuffix: 'README',
    };

    function executed(status: LumpExecutionResult['status'], message?: string): Awaited<ReturnType<RunIndependentLumpExecutionFn>> {
        return core.success({
            kind: 'executed' as const,
            lumpExecution,
            result: { status, finishedAt: '2026-12-15T00:01:00.000Z', branch: 'lump/releaseLine/README', ranContexts: ['README'], ...(message ? { message } : {}) },
            notes: [],
        });
    }

    function makeHandler(runner: RunIndependentLumpExecutionFn) {
        return command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runIndependentLumpExecution: runner });
    }

    it('calls runIndependentLumpExecution and never loads the lump config or runLumpFromLumpName in this process', async () => {
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('pushed'));
        const configSpy = vi.spyOn(getJsConfigFromLumpNameModule, 'getJsConfigFromLumpName');
        const legacySpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain('SUCCESS: Lump run successfully');
        expect(runner).toHaveBeenCalledWith(expect.objectContaining({
            lumpName: 'releaseLine',
            projectRoot,
            globalConfigFolderPath,
            liveStepWrite: expect.any(Function),
        }));
        expect(configSpy).not.toHaveBeenCalled();
        expect(legacySpy).not.toHaveBeenCalled();
    });

    it('passes --contextName and --discoveryBranch through, trimmed', async () => {
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('pushed'));
        await makeHandler(runner)({ options: { contextName: ' README ', discoveryBranch: ' ver/0.0.9 ' }, arguments: { lumpName: 'releaseLine' } });
        expect(runner).toHaveBeenCalledWith(expect.objectContaining({ contextName: 'README', discoveryBranch: 'ver/0.0.9' }));
    });

    it('wires a live abort signal (Ctrl-C, SIGTERM, SIGHUP cancel the LumpExecution)', async () => {
        const installSpy = vi.spyOn(installRunAbortHandlersModule, 'installRunAbortHandlers');
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('pushed'));
        await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });
        const signal = runner.mock.calls[0]?.[0].signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal?.aborted).toBe(false);
        expect(installSpy).toHaveBeenCalledTimes(1);
        expect(installSpy.mock.calls[0]?.[0].abortController.signal).toBe(signal);
    });

    it('does not switch the main worktree back after the run', async () => {
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockImplementation(async () => {
            execGit('switch -q -c moved-by-discovery', projectRoot);
            return executed('pushed');
        });
        await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });
        expect(gitCurrentBranch(projectRoot)).toBe('moved-by-discovery');
    });

    it('calls retainLumpcodeLogs once before the run, and still runs when it fails', async () => {
        const retainSpy = vi.spyOn(retainLumpcodeLogsModule, 'retainLumpcodeLogs').mockResolvedValue(core.failure('disk full'));
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('pushed'));

        const result = await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });

        expect(result.success).toBe(true);
        expect(retainSpy).toHaveBeenCalledTimes(1);
        expect(retainSpy.mock.invocationCallOrder[0]).toBeLessThan(runner.mock.invocationCallOrder[0]!);
        expect(warnSpy.mock.calls.some((call) => String(call[0]).includes('log retention failed'))).toBe(true);
    });

    it('calls the session sweep once before planning, and still runs when it throws', async () => {
        const sweep = vi.fn().mockRejectedValue(new Error('registry locked'));
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('pushed'));

        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runIndependentLumpExecution: runner, sweepSessions: sweep })({
            options: {},
            arguments: { lumpName: 'releaseLine' },
        });

        expect(result.success).toBe(true);
        expect(sweep).toHaveBeenCalledTimes(1);
        expect(sweep).toHaveBeenCalledWith(expect.objectContaining({ projectRoot, globalConfigFolderPath, projectName: 'run-cmd-test' }));
        expect(sweep.mock.invocationCallOrder[0]).toBeLessThan(runner.mock.invocationCallOrder[0]!);
        expect(warnSpy.mock.calls.some((call) => String(call[0]).includes('Session sweep failed: registry locked'))).toBe(true);
    });

    it('fails with the runner error (branch cap reached, config error in the branch discovery child)', async () => {
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(
            core.failure('Lump "releaseLine" has 1 open branch(es) (lump/releaseLine/a), which meets or exceeds maximumNumberOfConcurrentBranches (1).'),
        );
        const result = await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/maximumNumberOfConcurrentBranches \(1\)/);
    });

    it('fails when the LumpExecution ends failed or cancelled', async () => {
        for (const status of ['failed', 'cancelled'] as const) {
            const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed(status, 'stopped'));
            const result = await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages.join(' ')).toContain(`le-abcdefgh12345678 ${status}`);
        }
    });

    it('succeeds without running when there is nothing to do or the lump is disabled, with the notes', async () => {
        const nothing = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(core.success({
            kind: 'nothingToDo' as const,
            message: 'No toDo context to run for lump "releaseLine".',
            notes: ['Context "a" of lump "releaseLine" is reserved by queued LumpExecution le-x; run `lumpcode cancel le-x` to release it.'],
        }));
        const result = await makeHandler(nothing)({ options: {}, arguments: { lumpName: 'releaseLine' } });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toMatch(/lumpcode cancel le-x/);

        const disabled = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(core.success({
            kind: 'disabled' as const,
            message: 'Lump "releaseLine" is disabled; skipping run.',
        }));
        const skipped = await makeHandler(disabled)({ options: {}, arguments: { lumpName: 'releaseLine' } });
        expect(skipped.success && skipped.data.messages).toEqual(['Lump "releaseLine" is disabled; skipping run.']);
    });

    // push-per-context: unskip in the impl stage.
    it('exits 0 on a LumpExecution that pushed nothing (every context push: false) and prints the messages', async () => {
        const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(executed('nothingToDo', 'x; y'));

        const result = await makeHandler(runner)({ options: {}, arguments: { lumpName: 'releaseLine' } });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toContain('le-abcdefgh12345678 nothingToDo');
        expect(result.data.messages.join('\n')).toContain('(x; y)');
    });
});

describe('run command — shared mode', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createTempTestDirs({ prefix: 'lump-run-shared-' }));
        initBareRemoteAndCheckout(projectRoot, remoteDir);
        await fs.mkdir(path.join(localConfigFolderPath, 'lumps'), { recursive: true });
        await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'run-cmd-test' } });
        vi.mocked(core.runLump).mockResolvedValue(
            core.success({
                result: {
                    branchName: 'lump/run-cmd-test/README',
                    contextNames: ['README'],
                },
            } as unknown as core.RunLumpOutput),
        );
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
        vi.restoreAllMocks();
    });

    function makeHandler() {
        return command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath });
    }

    it('never calls runIndependentLumpExecution', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'legacyLine');
        const runner = vi.fn<RunIndependentLumpExecutionFn>();
        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runIndependentLumpExecution: runner })({
            options: {},
            arguments: { lumpName: 'legacyLine' },
        });
        expect(result.success).toBe(true);
        expect(runner).not.toHaveBeenCalled();
    });

    it('calls the session sweep once before planning', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'legacyLine');
        const sweep = vi.fn().mockResolvedValue({ taken: [] });
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, sweepSessions: sweep })({
            options: {},
            arguments: { lumpName: 'legacyLine' },
        });

        expect(result.success).toBe(true);
        expect(sweep).toHaveBeenCalledTimes(1);
        expect(sweep).toHaveBeenCalledWith(expect.objectContaining({ projectRoot, globalConfigFolderPath, projectName: 'run-cmd-test' }));
        expect(sweep.mock.invocationCallOrder[0]).toBeLessThan(runLumpSpy.mock.invocationCallOrder[0]!);
    });

    it('still runs when the session sweep throws', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'legacyLine');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const sweep = vi.fn().mockRejectedValue(new Error('registry locked'));

        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, sweepSessions: sweep })({
            options: {},
            arguments: { lumpName: 'legacyLine' },
        });

        expect(result.success).toBe(true);
        expect(sweep).toHaveBeenCalledTimes(1);
    });

    it('fails a JSON-only lump with the removal message', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        const lumpDir = path.join(localConfigFolderPath, 'lumps', 'legacy');
        await fs.mkdir(lumpDir, { recursive: true });
        await writeJsonFile({ filePath: path.join(lumpDir, 'config.json'), data: { contexts: [] } });

        const result = await makeHandler()({ options: { json: true }, arguments: { lumpName: 'legacy' } });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages).toContain(JSON_LUMP_CONFIG_REMOVED);
    });

    it('proceeds when discoveryBranch is unlisted (no allowlist)', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main', primaryBranches: ['main'] });
        await writeMinimalLump(projectRoot, 'legacyLine', { discoveryBranch: 'ver/0.0.7' });

        const result = await makeHandler()({ options: {}, arguments: { lumpName: 'legacyLine' } });

        expect(result.success).toBe(true);
    });

    it('passes --contextName through to the lump run', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        await writeMinimalLump(projectRoot, 'legacyLine');
        const runLumpSpy = vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName');

        await makeHandler()({ options: { contextName: ' README ' }, arguments: { lumpName: 'legacyLine' } });

        expect(runLumpSpy).toHaveBeenCalledWith(expect.objectContaining({ contextName: 'README', signal: expect.any(AbortSignal) }));
    });

    it('leaves the source checkout on main after run', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main', primaryBranches: ['main', 'ver/0.0.9'] });
        await createIntegrationBranch({ projectRoot, remoteDir, branchName: 'ver/0.0.9' });
        await writeMinimalLump(projectRoot, 'releaseLine', { discoveryBranch: 'ver/0.0.9', baseBranch: 'ver/0.0.9' });

        const result = await makeHandler()({ options: {}, arguments: { lumpName: 'releaseLine' } });

        expect(result.success).toBe(true);
        expect(gitCurrentBranch(projectRoot)).toBe('main');
    });

    it('warn-and-ignores --discoveryBranch', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main', primaryBranches: ['main'] });
        await writeMinimalLump(projectRoot, 'legacyLine', { discoveryBranch: 'ver/0.0.7' });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            const result = await makeHandler()({ options: { discoveryBranch: 'feature/a' }, arguments: { lumpName: 'legacyLine' } });
            expect(result.success).toBe(true);
            const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls].map((c) => String(c[0])).join('\n');
            expect(logged).toMatch(/discoveryBranch|ignored|shared/i);
        } finally {
            logSpy.mockRestore();
            warnSpy.mockRestore();
        }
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
                result: { branchName: 'make-my-new-lump', contextNames: [] },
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

    // push-per-context: unskip in the impl stage.
    it('passes the run\'s contextResults to the prompt, and [c] commits every context\'s marker, a notPushed one included', async () => {
        const contextResults = [
            { context: { name: 'ctxA', variables: {} }, outcome: 'pushed' as const, result: { succeeded: true, push: true } },
            { context: { name: 'ctxB', variables: {} }, outcome: 'notPushed' as const, result: { succeeded: true, push: false, message: 'not ready' } },
        ];
        vi.spyOn(runLumpFromLumpNameModule, 'runLumpFromLumpName').mockResolvedValue(core.success({
            skipped: false,
            result: { branchName: 'make-my-new-lump', contextNames: ['ctxA', 'ctxB'], contextResults },
        }) as Awaited<ReturnType<typeof runLumpFromLumpNameModule.runLumpFromLumpName>>);
        const promptSpy = vi.spyOn(promptSharedRunReviewModule, 'promptSharedRunReview').mockResolvedValue(core.success('commit'));
        const commitSpy = vi.spyOn(commitSharedRunReviewModule, 'commitSharedRunReview').mockResolvedValue(core.success(undefined));

        const result = await makeHandler()({ options: {}, arguments: { lumpName: 'reviewLump' } });

        expect(result.success).toBe(true);
        expect(promptSpy).toHaveBeenCalledWith(expect.objectContaining({ contextResults }));
        expect(commitSpy).toHaveBeenCalledWith(expect.objectContaining({ contextNames: ['ctxA', 'ctxB'] }));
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
            const runner = vi.fn<RunIndependentLumpExecutionFn>().mockResolvedValue(
                core.success({ kind: 'nothingToDo' as const, message: 'nothing', notes: [] }),
            );
            await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, runIndependentLumpExecution: runner })({
                options: {},
                arguments: { lumpName: 'typed' },
            });
        });

        expect((await fs.readFile(path.join(typesDir, '.version'), 'utf-8')).trim()).toBe(CLI_VERSION);
        await expect(fs.access(stale)).rejects.toThrow();
        await expect(fs.access(path.join(typesDir, 'lumpcode', 'package.json'))).resolves.toBeUndefined();
    });
});
