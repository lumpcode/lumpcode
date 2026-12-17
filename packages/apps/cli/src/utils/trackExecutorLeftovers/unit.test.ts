import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { trackStepIsolation } from '@lumpcode/core';

import type { ExecutorLeftovers, LumpExecution, LumpExecutionFile } from '../../types/LumpExecution';
import { readProcessStartId } from '../processStartId';
import { trackExecutorLeftovers } from './main';

const lumpExecution: LumpExecution = {
    version: 1,
    id: 'le-track',
    createdAt: '2026-12-15T00:00:00.000Z',
    trigger: 'run',
    lumpName: 'l',
    discoveryBranch: 'main',
    plannedSha: 'x',
    baseBranch: 'main',
    contextNames: ['a'],
    branchSuffix: 'a',
};
const owner = { pid: 1234, startId: 's' };

function fakeQueue(delays: number[] = []) {
    const writes: ExecutorLeftovers[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    return {
        writes,
        maxInFlight: () => maxInFlight,
        queue: {
            update: async (_id: string, _owner: unknown, item: LumpExecutionFile) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((resolve) => setTimeout(resolve, delays.shift() ?? 0));
                writes.push(item.leftovers!);
                inFlight -= 1;
            },
        },
    };
}

describe('trackExecutorLeftovers', () => {
    const children: ChildProcess[] = [];
    const untracks: Array<() => void> = [];

    afterEach(() => {
        for (const untrack of untracks.splice(0)) untrack();
        for (const child of children.splice(0)) child.kill('SIGKILL');
    });

    function liveGroup(): number {
        const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
        children.push(child);
        return child.pid!;
    }

    it('writes process groups ({ pgid, startId }) and scopes ({ scope }) as they start and end', async () => {
        const fake = fakeQueue();
        const tracker = trackExecutorLeftovers({ queue: fake.queue, lumpExecution, owner, worktreePath: '/wt' });
        const pgid = liveGroup();
        const startId = await readProcessStartId(pgid);
        const untrackGroup = trackStepIsolation({ kind: 'processGroup', pgid });
        untracks.push(untrackGroup);
        const untrackScope = trackStepIsolation({ kind: 'systemdScope', unitName: 'lump-l-a-x.scope' });
        untracks.push(untrackScope);
        await tracker.flush();
        expect(fake.writes.at(-1)).toEqual({
            worktreePath: '/wt',
            calls: [{ pgid, startId }, { scope: 'lump-l-a-x.scope' }],
        });

        untrackGroup();
        untrackScope();
        await tracker.flush();
        expect(fake.writes.at(-1)).toEqual({ worktreePath: '/wt', calls: [] });
        expect(fake.writes[0]).toEqual({ worktreePath: '/wt', calls: [] });
        tracker.dispose();
    });

    it('writes concurrent changes in order, one at a time: the last write is the last state', async () => {
        const fake = fakeQueue([30, 0, 20, 0, 10]);
        const tracker = trackExecutorLeftovers({ queue: fake.queue, lumpExecution, owner, worktreePath: '/wt' });
        const a = liveGroup();
        const b = liveGroup();
        const untrackA = trackStepIsolation({ kind: 'processGroup', pgid: a });
        const untrackB = trackStepIsolation({ kind: 'processGroup', pgid: b });
        untrackA();
        untracks.push(untrackB);
        await tracker.flush();

        expect(fake.maxInFlight()).toBe(1);
        expect(fake.writes.map((w) => w.calls.map((c) => ('pgid' in c ? c.pgid : c.scope)))).toEqual([[], [a], [a, b], [b]]);
        tracker.dispose();
    });

    it('stops writing once disposed', async () => {
        const fake = fakeQueue();
        const tracker = trackExecutorLeftovers({ queue: fake.queue, lumpExecution, owner, worktreePath: '/wt' });
        await tracker.flush();
        const count = fake.writes.length;
        tracker.dispose();
        untracks.push(trackStepIsolation({ kind: 'processGroup', pgid: liveGroup() }));
        await tracker.flush();
        expect(fake.writes).toHaveLength(count);
    });
});
