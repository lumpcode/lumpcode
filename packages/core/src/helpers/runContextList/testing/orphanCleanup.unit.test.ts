import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { ShellResult, WorkflowFn } from '../../../types';
import {
    isRunning,
    orphanLeavingShellArgs,
    waitForReadyFile,
} from '../../../testing/processTreeTestHelpers';
import { runContextList } from '../main';
import { contextListParams, initTestGitRepo } from './testHelpers';

describe('runContextList leftover processes', () => {
    let projectRoot: string;
    const activePids = new Set<number>();

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'workflow-orphans-'));
        initTestGitRepo(projectRoot);
    });

    afterEach(async () => {
        for (const pid of activePids) {
            try {
                process.kill(pid, 'SIGKILL');
            } catch {
                // already gone
            }
        }
        activePids.clear();
        await rm(projectRoot, { recursive: true, force: true });
    });

    function runWorkflow(input: { workflow: WorkflowFn; signal?: AbortSignal }) {
        const { workflow, signal } = input;
        return runContextList(contextListParams(projectRoot, {
            workflow,
            lumpName: 'orphans',
            ...(signal ? { signal } : {}),
        }));
    }

    function orphanShell(readyFile: string, tail: string, seen?: ShellResult[]): WorkflowFn {
        return async ({ shell }) => {
            const result = await shell({ executable: 'sh', args: orphanLeavingShellArgs({ readyFile, tail }) });
            seen?.push(result);
        };
    }

    describe.skipIf(process.platform === 'win32')('in a systemd scope or its own process group', () => {
        it.each([
            { outcome: 'succeeds', tail: 'exit 0', shellSucceeds: true },
            { outcome: 'fails', tail: 'exit 3', shellSucceeds: false },
        ])('kills a background orphan once the shell call $outcome', async ({ tail, shellSucceeds }) => {
            const readyFile = join(projectRoot, 'ready.json');
            const seen: ShellResult[] = [];
            const resultPromise = runWorkflow({ workflow: orphanShell(readyFile, tail, seen) });

            const { pids } = await waitForReadyFile(readyFile);
            for (const pid of pids) activePids.add(pid);

            const result = await resultPromise;
            expect(result.success).toBe(true);
            expect(seen[0]?.succeeded).toBe(shellSucceeds);
            for (const pid of pids) {
                expect(await isRunning(pid)).toBe(false);
            }
        });

        it('kills a background orphan when the run is aborted', async () => {
            const readyFile = join(projectRoot, 'ready-abort.json');
            const controller = new AbortController();
            const resultPromise = runWorkflow({
                workflow: orphanShell(readyFile, 'sleep 60'),
                signal: controller.signal,
            });

            const { pids } = await waitForReadyFile(readyFile);
            for (const pid of pids) activePids.add(pid);
            controller.abort();

            const result = await resultPromise;
            expect(result.success).toBe(false);
            if (!result.success) expect(result.data.reason).toBe('stepWalkFailed');
            for (const pid of pids) {
                expect(await isRunning(pid)).toBe(false);
            }
        });
    });

    it.skipIf(process.platform === 'win32')('returns exitCode null for a shell killed by a signal', async () => {
        const seen: ShellResult[] = [];
        const result = await runWorkflow({
            workflow: async ({ shell }) => {
                seen.push(await shell({
                    executable: process.execPath,
                    args: ['-e', 'process.kill(process.pid, "SIGTERM")'],
                }));
            },
        });

        expect(result.success).toBe(true);
        expect(seen[0]).toMatchObject({ succeeded: false, exitCode: null, timedOut: false });
    });
});
