import type { DueItem } from '../types/DueItem';
import type { LumpExecution } from '../types/LumpExecution';

/** A LumpExecution file for queue fixtures: a worker one (from a due item of group `g`) or a `lumpcode run` one. */
export function fixtureLumpExecution(id: string, input: { worker: boolean; lumpName?: string; createdAt?: string }): LumpExecution {
    return {
        version: 1,
        id,
        createdAt: input.createdAt ?? new Date().toISOString(),
        ...(input.worker ? { dueItemId: `cron-g-${id}`, groupId: 'g', trigger: 'cron' as const } : { trigger: 'run' as const }),
        lumpName: input.lumpName ?? 'alpha',
        discoveryBranch: 'main',
        plannedSha: 'abc',
        baseBranch: 'main',
        contextNames: [`ctx-${id}`],
        branchSuffix: id.slice(3, 11),
    };
}

/** A cron due item for queue fixtures. */
export function fixtureDueItem(id: string, input: { dueAt: string; groupId?: string; cyclePosition?: number; lumpName?: string }): DueItem {
    return {
        version: 1,
        id,
        createdAt: input.dueAt,
        trigger: 'cron',
        dueAt: input.dueAt,
        groupId: input.groupId ?? 'g',
        lumpName: input.lumpName ?? 'alpha',
        cyclePosition: input.cyclePosition ?? 0,
    };
}
