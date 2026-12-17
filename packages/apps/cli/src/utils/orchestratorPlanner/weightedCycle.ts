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

/** Planning queues live with the planning pieces `lumpcode run` shares. */
export { buildPlanningQueues } from '../lumpExecutionPlanning';
