import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { writeLocalJson } from '../../../testing';
import { SHARED_MODE_NO_DAEMON_MESSAGE } from '../../../utils';
import { listLiveWorkerProcessLockHolders } from '../../../utils/workerLocks';
import { readWorkerState } from '../../../utils/workerState';
import { localConfigFolderPath, makeStartHandler, setupStartTestRepo, teardownStartTestRepo } from './testHelpers';

const PROJECT_NAME = 'supervise-only-project';

/** `--superviseOnly` takes the same path as `start` until `worker-commands` removes it. */
describe('start --superviseOnly', () => {
    let projectRoot: string;
    let remoteDir: string;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
        ({ projectRoot, remoteDir, globalConfigFolderPath } = await setupStartTestRepo({ tmpPrefix: 'lump-supervise-only', projectName: PROJECT_NAME }));
        await writeLocalJson(localConfigFolderPath(projectRoot), { mode: 'dedicated', primaryBranch: 'main' });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await teardownStartTestRepo({ projectRoot, remoteDir, globalConfigFolderPath, projectName: PROJECT_NAME });
    });
    const deps = () => ({ projectRoot, remoteDir, globalConfigFolderPath });
    const supervisors = () => listLiveWorkerProcessLockHolders({ globalConfigFolderPath, projectName: PROJECT_NAME, process: 'supervisor' });

    it('fails sharedModeNoDaemon in shared mode', async () => {
        await writeLocalJson(localConfigFolderPath(projectRoot), { mode: 'shared', primaryBranch: 'main' });
        const result = await makeStartHandler(deps())({ options: { superviseOnly: true }, arguments: {} });
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data.messages[0]).toBe(SHARED_MODE_NO_DAEMON_MESSAGE);
        expect(await supervisors()).toEqual([]);
    });

    it('launches the worker the same way: a supervisor lock holder and state.json running', async () => {
        const result = await makeStartHandler(deps())({ options: { superviseOnly: true }, arguments: {} });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('unreachable');
        const holders = await supervisors();
        expect(holders).toHaveLength(1);
        expect(result.data.data).toMatchObject({ status: 'started', pid: holders[0]!.pid });
        expect((await readWorkerState({ globalConfigFolderPath, projectName: PROJECT_NAME })).data?.desired).toBe('running');
    });

    it('is a no-op naming the live supervisor when run again', async () => {
        const first = await makeStartHandler(deps())({ options: { superviseOnly: true }, arguments: {} });
        const second = await makeStartHandler(deps())({ options: { superviseOnly: true }, arguments: {} });
        expect(second.success).toBe(true);
        if (!first.success || !second.success) throw new Error('unreachable');
        expect(second.data.data).toMatchObject({ status: 'alreadyRunning', pid: first.data.data!.pid });
        expect(await supervisors()).toHaveLength(1);
    });
});
