import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { PlanningQueue } from '../../types/DueItem';

function gcd(a: number, b: number): number {
    return b === 0 ? a : gcd(b, a % b);
}

/**
 * A group's cycle (decision 4a): each lump as many times as its weight, weights reduced by their
 * gcd, interleaved by smooth weighted round-robin. At each position every lump adds its weight
 * to its counter, the highest counter wins (ties: lump name order), the winner subtracts the sum
 * of the weights. The counters live only in this call: weights 3 and 1 give a, a, b, a.
 */
export function buildWeightedCycle(weights: Record<string, number>): string[] {
    const names = Object.keys(weights)
        .filter((name) => weights[name]! > 0)
        .sort();
    if (names.length === 0) return [];
    const divisor = names.reduce((acc, name) => gcd(acc, weights[name]!), 0);
    const reduced = names.map((name) => weights[name]! / divisor);
    const total = reduced.reduce((sum, weight) => sum + weight, 0);
    const counters = names.map(() => 0);
    const cycle: string[] = [];
    for (let position = 0; position < total; position++) {
        let winner = 0;
        for (let i = 0; i < names.length; i++) {
            counters[i]! += reduced[i]!;
            if (counters[i]! > counters[winner]!) winner = i;
        }
        counters[winner]! -= total;
        cycle.push(names[winner]!);
    }
    return cycle;
}

type Candidate = { line: DiscoveredLine; order: number; free: DiscoveredLine['contexts'] };

function rank(a: Candidate, b: Candidate): number {
    return (
        a.free[0]!.priority - b.free[0]!.priority ||
        (a.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) - (b.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) ||
        a.order - b.order
    );
}

/**
 * One planning queue per lump (decisions 4, 12): its next LumpExecutions in order, up to
 * `demand[lump]` entries (default: as many as its free contexts give). Each entry is one line
 * and up to `numberOfContextsPerBranch` contexts, taken each time as the best free contexts
 * across the lump's lines (strict priority; ties in discovery rule order, then line order), so
 * the same line can come several times in a row. `reserved` contexts (by lump) are excluded and
 * each entry reserves its own; a context whose `dependsOnContexts` names a context still to do
 * waits, so it never shares a LumpExecution with its dependency. `openBranches[lump]` starts the
 * `maximumNumberOfConcurrentBranches` count and each entry adds one branch.
 */
export function buildPlanningQueues(input: {
    lines: DiscoveredLine[];
    reserved: Map<string, Set<string>>;
    openBranches?: Map<string, number>;
    demand?: Map<string, number>;
    /** Called once for a lump whose queue stopped on `maximumNumberOfConcurrentBranches`. */
    onCap?: (lumpName: string) => void;
}): Map<string, PlanningQueue> {
    const byLump = new Map<string, DiscoveredLine[]>();
    for (const line of input.lines) {
        if (line.error !== undefined) continue;
        byLump.set(line.lumpName, [...(byLump.get(line.lumpName) ?? []), line]);
    }
    const queues = new Map<string, PlanningQueue>();
    for (const [lumpName, lines] of byLump) {
        const taken = new Set(input.reserved.get(lumpName) ?? []);
        const pending = new Set(lines.flatMap((line) => line.contexts.map((context) => context.name)));
        const runnable = (context: DiscoveredLine['contexts'][number]) =>
            !taken.has(context.name) && !context.dependsOnContexts.some((dependency) => pending.has(dependency));
        let branches = input.openBranches?.get(lumpName) ?? 0;
        const demand = input.demand?.get(lumpName) ?? Number.POSITIVE_INFINITY;
        const queue: PlanningQueue = [];
        while (queue.length < demand) {
            const best = lines
                .map((line, order) => ({ line, order, free: [...line.contexts].filter(runnable).sort((a, b) => a.priority - b.priority) }))
                .filter((candidate) => candidate.free.length > 0)
                .sort(rank)[0];
            if (!best) break;
            const cap = best.line.maximumNumberOfConcurrentBranches;
            if (cap !== undefined && branches >= cap) {
                input.onCap?.(lumpName);
                break;
            }
            const contextNames = best.free.slice(0, Math.max(1, best.line.numberOfContextsPerBranch ?? 1)).map((context) => context.name);
            for (const name of contextNames) taken.add(name);
            queue.push({ line: best.line, contextNames });
            branches++;
        }
        queues.set(lumpName, queue);
    }
    return queues;
}
