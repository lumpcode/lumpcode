import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

import { failure, success } from '@lumpcode/core';

import { writeLocalJson, writeMinimalLump } from '../../../testing';
import { SHARED_MODE_NO_DAEMON_MESSAGE, createTempTestDirs, removeTempTestDirs } from '../../../utils';
import * as ensureProjectSupervisorModule from '../../../utils/ensureProjectSupervisor';
import * as launchOrchestratorModule from '../../../utils/launchOrchestrator';
import { writeJsonFile } from '../../../utils/writeJsonFile';
import { command } from '../main';
import {
    localConfigFolderPath,
    makeStartHandler,
    setupStartTestRepo,
    teardownStartTestRepo,
    writeDefaultLocalJson,
    writeDefaultProjectJson,
} from './testHelpers';

describe('start command', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;
    let launchSpy: MockInstance<typeof launchOrchestratorModule.launchOrchestrator>;

    beforeEach(async () => {
        const project = await setupStartTestRepo({ tmpPrefix: 'lump-start' });
        projectRoot = project.projectRoot;
        remoteDir = project.remoteDir;
        globalConfigFolderPath = project.globalConfigFolderPath;
        launchSpy = vi
            .spyOn(launchOrchestratorModule, 'launchOrchestrator')
            .mockResolvedValue(success({ status: 'started' as const, pid: 4242 }));
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await teardownStartTestRepo({ projectRoot, remoteDir, globalConfigFolderPath });
    });
    const deps = () => ({ projectRoot, remoteDir, globalConfigFolderPath });

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-start-bad-', remote: false });
        try {
            const handle = command.handlerMaker({
                projectRoot: dirs.projectRoot,
                localConfigFolderPath: dirs.localConfigFolderPath,
                globalConfigFolderPath: dirs.globalConfigFolderPath,
            });
            const result = await handle({ options: {}, arguments: {} });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
            expect(launchSpy).not.toHaveBeenCalled();
        } finally {
            await removeTempTestDirs(dirs);
        }
    });

    it('fails before launching when .lumpcode/local.json is missing', async () => {
        await writeMinimalLump(projectRoot, 'alpha');
        await writeDefaultProjectJson(projectRoot, 'test-no-local');

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('local.json');
        expect(launchSpy).not.toHaveBeenCalled();
    });

    it('launches the orchestrator detached and names its pid and worker.log', async () => {
        await writeDefaultProjectJson(projectRoot, 'orchestrator-start-project');
        await writeDefaultLocalJson(projectRoot);
        const supervisorSpy = vi.spyOn(ensureProjectSupervisorModule, 'ensureProjectSupervisor');

        const result = await command.handlerMaker({
            projectRoot,
            localConfigFolderPath: localConfigFolderPath(projectRoot),
            globalConfigFolderPath,
        })({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(launchSpy).toHaveBeenCalledTimes(1);
        expect(launchSpy.mock.calls[0]![0]).toMatchObject({
            projectRoot,
            globalConfigFolderPath,
            projectName: 'orchestrator-start-project',
            foreground: false,
        });
        expect(result.data.messages.join('\n')).toMatch(/Orchestrator of "orchestrator-start-project" started \(pid 4242\)/);
        expect(result.data.messages.join('\n')).toContain('worker.log');
        expect(result.data.data).toEqual({
            projectName: 'orchestrator-start-project',
            status: 'started',
            pid: 4242,
        });
        expect(supervisorSpy).not.toHaveBeenCalled();
    });

    it('runs the orchestrator in the foreground with --foreground and forwards --maxParallelRun', async () => {
        await writeDefaultProjectJson(projectRoot, 'orchestrator-foreground-project');
        await writeDefaultLocalJson(projectRoot);
        launchSpy.mockResolvedValue(success({ status: 'stopped' as const }));
        const waitForShutdownOverride = async () => {};

        const result = await makeStartHandler(deps(), { waitForShutdownOverride })({
            options: { foreground: true, maxParallelRun: 3 },
            arguments: {},
        });

        expect(result.success).toBe(true);
        expect(launchSpy.mock.calls[0]![0]).toMatchObject({
            foreground: true,
            maxParallelRun: 3,
            waitForShutdownOverride,
        });
    });

    it('reports an orchestrator that is already running', async () => {
        await writeDefaultProjectJson(projectRoot, 'orchestrator-running-project');
        await writeDefaultLocalJson(projectRoot);
        launchSpy.mockResolvedValue(success({ status: 'alreadyRunning' as const, pid: 77 }));

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toMatch(/already running \(pid 77\)/);
    });

    it('returns a launch failure', async () => {
        await writeDefaultProjectJson(projectRoot, 'orchestrator-fail-project');
        await writeDefaultLocalJson(projectRoot);
        launchSpy.mockResolvedValue(failure('The orchestrator process did not start.'));

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toContain('did not start');
    });

    it('ignores per-daemon options with a warning that groups replaced them', async () => {
        await writeDefaultProjectJson(projectRoot, 'orchestrator-ignored-flags-project');
        await writeDefaultLocalJson(projectRoot);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const result = await makeStartHandler(deps())({
            options: { include: 'alpha', daemonId: 'nightly', cronSetup: '%%%' },
            arguments: {},
        });

        expect(result.success).toBe(true);
        expect(launchSpy).toHaveBeenCalledTimes(1);
        const launchInput = launchSpy.mock.calls[0]![0] as Record<string, unknown>;
        expect(launchInput).not.toHaveProperty('include');
        expect(launchInput).not.toHaveProperty('daemonId');
        const warned = warnSpy.mock.calls.flat().join('\n');
        expect(warned).toMatch(/--include, --daemonId, --cronSetup ignored/);
        expect(warned).toContain('.lumpcode/groups/');
    });

    it('rejects a --maxParallelRun that is not a positive integer', async () => {
        await writeDefaultProjectJson(projectRoot, 'max-parallel-invalid-project');
        await writeDefaultLocalJson(projectRoot);

        const result = await makeStartHandler(deps())({
            options: { maxParallelRun: 0 },
            arguments: {},
        });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe('--maxParallelRun must be a positive integer.');
        expect(launchSpy).not.toHaveBeenCalled();
    });

    describe('shared mode refuse (shared-mode-no-daemon)', () => {
        it('fails start with sharedModeNoDaemon and does not launch the orchestrator', async () => {
            await writeLocalJson(localConfigFolderPath(projectRoot), {
                mode: 'shared',
                primaryBranch: 'main',
            });
            await writeMinimalLump(projectRoot, 'alpha');

            const result = await makeStartHandler(deps())({
                options: { foreground: true, maxParallelRun: 2 },
                arguments: {},
            });
            expect(result.success).toBe(false);
            if (result.success) throw new Error('unreachable');
            expect(result.data.messages[0]).toBe(SHARED_MODE_NO_DAEMON_MESSAGE);
            expect(JSON.stringify(result.data)).toContain('sharedModeNoDaemon');
            expect(launchSpy).not.toHaveBeenCalled();
        });
    });

    it('fails start when the merged primary branch is missing', async () => {
        await writeJsonFile({
            filePath: path.join(projectRoot, '.lumpcode', 'project.json'),
            data: { projectName: 'no-primary-project' },
        });
        await writeJsonFile({
            filePath: path.join(projectRoot, '.lumpcode', 'local.json'),
            data: { mode: 'dedicated' },
        });
        await writeMinimalLump(projectRoot, 'alpha');

        const result = await makeStartHandler(deps())({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join(' ')).toMatch(/primaryBranch|primaryBranches|project\.json|local\.json/i);
        expect(launchSpy).not.toHaveBeenCalled();
    });
});
