import { describe, expect, it } from 'vitest';

import { listLiveWorkerProcessLockHolders } from '../utils/workerLocks';
import { readWorkerState } from '../utils/workerState';
import { expectCliOk, runE2eCli, useE2eProjects } from './harness';

/** Decision 1a: only start and restart launch the worker; other commands warn when it should run but does not. */
describe('E2E worker warning', () => {
    const { createProject } = useE2eProjects({ stopDaemonOnTeardown: true });

    it('WORKER-W1 a killed supervisor: lump-status warns on stderr, --json stays parseable, nothing is launched; start brings the worker back', async () => {
        const project = await createProject({ lumps: [{ name: 'alpha' }] });
        const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: project.projectName };
        const supervisors = () => listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' });

        const started = await runE2eCli({ project, args: ['start', '--json'] });
        expectCliOk(started, 'start');
        const pid = started.json.data?.pid as number;
        expect(started.stderr).not.toContain('should run but does not');
        process.kill(pid, 'SIGKILL');
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await supervisors()).toEqual([]);
        expect((await readWorkerState(worker)).data?.desired).toBe('running');

        const status = await runE2eCli({ project, args: ['lump-status'] });
        expect(status.code).toBe(0);
        expect(status.stderr).toContain('the worker should run but does not: run `lumpcode start`');
        expect(status.stdout).not.toContain('should run but does not');

        const json = await runE2eCli({ project, args: ['lump-status', '--json'] });
        expect(json.code).toBe(0);
        expect(() => JSON.parse(json.stdout)).not.toThrow();
        expect(json.stderr).toContain('should run but does not');

        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect(await supervisors()).toEqual([]);

        const restarted = await runE2eCli({ project, args: ['start', '--json'] });
        expectCliOk(restarted, 'start');
        expect(restarted.json.data).toMatchObject({ status: 'started' });
        expect((await supervisors()).map((holder) => holder.pid)).toEqual([restarted.json.data?.pid]);
        const after = await runE2eCli({ project, args: ['lump-status', '--json'] });
        expect(after.stderr).not.toContain('should run but does not');
    });
});
