import { writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { pollUntil } from '../utils';
import {
    E2E_GROUP_CRON,
    forcePushBranch,
    git,
    isAlive,
    readExecutionQueue,
    readWorkerLog,
    startWorker,
    useE2eProjects,
    waitForRemoteMarker,
    waitForWorkerStatus,
} from './harness';

const TEST_TIMEOUT_MS = 360_000;

describe('E2E worker network', () => {
    const { createProject } = useE2eProjects({ stopWorkerOnTeardown: true });

    it('WORKER-N1 the remote unreachable, then restored: runs fail cleanly, nothing stays in running/, work resumes', async () => {
        const lumpName = 'netLump';
        const project = await createProject({ groups: { e2e: { cron: E2E_GROUP_CRON } }, lumps: [{ name: lumpName }] });
        const hidden = `${project.remoteDir}-unreachable`;
        // Cut before the first round: every remote read fails.
        await fs.rename(project.remoteDir, hidden);
        try {
            await startWorker(project);
            // Two ticks and a batch with the remote gone.
            await pollUntil({
                timeoutMs: 120_000,
                intervalMs: 500,
                timeoutError: () => new Error(`the worker never hit the cut remote\n${readWorkerLog(project).slice(-4000)}`),
                poll: () => (/ls-remote|fetch|remote/i.test(readWorkerLog(project)) && /WARN|ERROR/.test(readWorkerLog(project)) ? true : undefined),
            });
            await new Promise((resolve) => setTimeout(resolve, 35_000));
            const status = await waitForWorkerStatus({ project, what: 'the worker stays up while the remote is cut', predicate: (s) => s.state === 'running' && s.processes.orchestrator.up });
            // Nothing stuck: every running/ file has a live owner, and no LumpExecution pushed.
            for (const item of readExecutionQueue(project, 'running')) expect(item.owner && isAlive(item.owner.pid)).toBe(true);
            expect(status.dueQueue.running.every((item) => item.ownerAlive !== false)).toBe(true);
            expect(readExecutionQueue(project, 'done').filter((item) => item.result?.status === 'pushed')).toEqual([]);
        } finally {
            await fs.rename(hidden, project.remoteDir);
        }

        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'README', timeoutMs: 180_000 });
        await pollUntil({
            timeoutMs: 60_000,
            intervalMs: 500,
            timeoutError: 'a LumpExecution stayed running after the remote came back',
            poll: () => (readExecutionQueue(project, 'running').length === 0 ? true : undefined),
        });
    }, TEST_TIMEOUT_MS);

    it('WORKER-N2 a force-push on a discovery branch: the discovery worktree slot follows it', async () => {
        const lumpName = 'releaseLump';
        const project = await createProject({
            localJson: { mode: 'dedicated', primaryBranch: 'main', primaryBranches: ['main', 'release'], maxDiscoveryWorktrees: 2 },
            groups: { e2e: { cron: E2E_GROUP_CRON } },
            lumps: [{ name: lumpName, discoveryBranch: 'release', baseBranch: 'release' }],
        });
        git('push -q origin main:release', project.projectRoot);
        await startWorker(project);
        await waitForRemoteMarker({ remoteDir: project.remoteDir, lumpName, contextName: 'README', timeoutMs: 180_000 });
        await waitForWorkerStatus({
            project,
            what: 'a slot holds release',
            predicate: (s) => s.discoveryWorktreeSlots.some((slot) => slot.branch === 'release'),
        });

        const newSha = forcePushBranch({
            remoteDir: project.remoteDir,
            scratchDir: project.homeDir,
            branch: 'release',
            // The tip itself is amended: history is rewritten, not fast-forwarded.
            mutate: (clone) => writeFileSync(path.join(clone, 'FORCED.md'), '# forced\n'),
        });

        const status = await waitForWorkerStatus({
            project,
            timeoutMs: 180_000,
            what: `the release slot at the force-pushed sha ${newSha}`,
            predicate: (s) => s.discoveryWorktreeSlots.some((slot) => slot.branch === 'release' && slot.refreshedSha === newSha),
        });
        const slot = status.discoveryWorktreeSlots.find((candidate) => candidate.branch === 'release')!;
        const slotPath = slot.index === 0 ? project.projectRoot : path.join(project.projectRoot, '.lumpcode', 'discovery', String(slot.index));
        expect(git('rev-parse HEAD', slotPath)).toBe(newSha);
        expect(git('symbolic-ref --short HEAD', slotPath)).toBe('release');
    }, TEST_TIMEOUT_MS);
});
