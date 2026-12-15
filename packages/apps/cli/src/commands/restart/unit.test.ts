import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

import { failure, success } from '@lumpcode/core';

import { createDaemonCommandTestProject, writeLocalJson } from '../../testing';
import * as launchOrchestratorModule from '../../utils/launchOrchestrator';
import { command as restartCommand } from './main';
import { SHARED_MODE_NO_DAEMON_MESSAGE, createTempTestDirs, removeTempTestDirs } from '../../utils';

describe('restart command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    let stopSpy: MockInstance<typeof launchOrchestratorModule.stopOrchestrator>;
    let launchSpy: MockInstance<typeof launchOrchestratorModule.launchOrchestrator>;
    const projectName = 'restart-test-project';

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createDaemonCommandTestProject({ prefix: 'lump-restart-', projectName }));
        stopSpy = vi
            .spyOn(launchOrchestratorModule, 'stopOrchestrator')
            .mockResolvedValue({ status: 'stopped', pid: 111 });
        launchSpy = vi
            .spyOn(launchOrchestratorModule, 'launchOrchestrator')
            .mockResolvedValue(success({ status: 'started' as const, pid: 222 }));
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    function makeRestartHandler(
        overrides: Partial<Parameters<typeof restartCommand.handlerMaker>[0]> = {},
    ) {
        return restartCommand.handlerMaker({
            projectRoot,
            localConfigFolderPath,
            globalConfigFolderPath,
            ...overrides,
        });
    }

    it('fails when not a Lumpcode project root', async () => {
        const dirs = await createTempTestDirs({ prefix: 'lump-restart-bad-', remote: false });
        try {
            const handle = restartCommand.handlerMaker({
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

    it('fails sharedModeNoDaemon when local.json mode is shared (shared-mode-no-daemon)', async () => {
        await writeLocalJson(localConfigFolderPath, { mode: 'shared', primaryBranch: 'main' });
        const result = await makeRestartHandler()({ options: {}, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe(SHARED_MODE_NO_DAEMON_MESSAGE);
        expect(JSON.stringify(result.data)).toContain('sharedModeNoDaemon');
        expect(stopSpy).not.toHaveBeenCalled();
        expect(launchSpy).not.toHaveBeenCalled();
    });

    it('stops the running orchestrator, then launches it detached', async () => {
        const result = await makeRestartHandler({ orchestratorStopWaitMs: 1234 })({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(stopSpy).toHaveBeenCalledWith(
            expect.objectContaining({ globalConfigFolderPath, projectName, waitMs: 1234 }),
        );
        expect(launchSpy).toHaveBeenCalledTimes(1);
        const launchInput = launchSpy.mock.calls[0]![0];
        expect(launchInput).toMatchObject({ projectRoot, globalConfigFolderPath, projectName });
        expect(launchInput.foreground).toBeUndefined();
        expect(stopSpy.mock.invocationCallOrder[0]!).toBeLessThan(launchSpy.mock.invocationCallOrder[0]!);
        expect(result.data.messages[0]).toContain('Stopped the orchestrator');
        expect(result.data.messages[0]).toContain('pid 111');
        expect(result.data.messages[1]).toMatch(/started \(pid 222\)/);
        expect(result.data.data).toEqual({ projectName, status: 'started', pid: 222 });
    });

    it('launches the orchestrator when none was running', async () => {
        stopSpy.mockResolvedValue({ status: 'notRunning' });

        const result = await makeRestartHandler()({ options: {}, arguments: {} });

        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toContain('was not running');
        expect(launchSpy).toHaveBeenCalledTimes(1);
    });

    it('does not relaunch when the orchestrator does not stop in time', async () => {
        stopSpy.mockResolvedValue({ status: 'timeout', pid: 111 });

        const result = await makeRestartHandler()({ options: {}, arguments: {} });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toMatch(/did not stop.*not relaunched/);
        expect(launchSpy).not.toHaveBeenCalled();
    });

    it('returns a launch failure', async () => {
        launchSpy.mockResolvedValue(failure('The orchestrator process did not start.'));

        const result = await makeRestartHandler()({ options: {}, arguments: {} });

        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages.join('\n')).toContain('did not start');
    });
});
