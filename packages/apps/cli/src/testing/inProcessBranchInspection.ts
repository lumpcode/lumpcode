import type { BranchInspectInput } from '../types/BranchDiscovery';
import { inspectBranch } from '../utils/discoverBranch';
import type { BranchInspectionRunner } from '../utils/spawnBranchDiscovery';

/**
 * A `BranchInspectionRunner` for command unit tests: runs `inspectBranch` in this process on the
 * test's own tree (no remote, no discovery worktree slot), with the same redirect step as
 * `spawnBranchInspection`. Records each inspected branch in `calls`.
 */
export function inProcessBranchInspection(input: { projectRoot: string }): BranchInspectionRunner & { calls: BranchInspectInput[] } {
    const calls: BranchInspectInput[] = [];
    const runner = (async (options) => {
        const run = (inspect: BranchInspectInput) => {
            calls.push(inspect);
            return inspectBranch({
                projectRoot: options.projectRoot,
                globalConfigFolderPath: options.globalConfigFolderPath,
                logger: options.logger,
                inspect,
                tree: { path: input.projectRoot, sha: 'HEAD' },
            });
        };
        const first = await run(options.inspect);
        if (!first.success || !first.data.ok || !('redirect' in first.data)) return first;
        return run({ ...options.inspect, branch: first.data.redirect, explicitBranch: true });
    }) as BranchInspectionRunner & { calls: BranchInspectInput[] };
    runner.calls = calls;
    return runner;
}
