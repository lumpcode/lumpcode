import { discoverBranch } from '../utils/discoverBranch';
import { type BranchDiscoveryRunner, createPlannerState, type PlannerContext } from '../utils/orchestratorPlanner';
import { createTickState, runOrchestratorTick, type TickState } from '../utils/orchestratorTick';
import { readProcessStartId } from '../utils/processStartId';
import { createSpyLogger, type SpyLogger } from './createSpyLogger';
import { EXECUTOR_TEST_PROJECT } from './executorProject';
import type { OrchestratorProject } from './orchestratorProject';

/** Branch discovery in this process (Vitest has no CLI bundle to re-run), on the real pool. */
export const inProcessBranchDiscovery: BranchDiscoveryRunner = (input) => discoverBranch({ ...input, slotWaitTimeoutMs: 30_000 });

/** One orchestrator tick far from any fire: the tests write their due items themselves. */
export async function readPlannerTick(project: OrchestratorProject): Promise<TickState> {
  const state = createTickState();
  await runOrchestratorTick({
    projectRoot: project.projectRoot,
    globalConfigFolderPath: project.globalConfigFolderPath,
    projectName: EXECUTOR_TEST_PROJECT,
    localConfig: await project.localConfig(),
    state,
    dueQueue: project.dueQueue,
    logger: createSpyLogger(),
    now: new Date('2026-12-13T10:01:00Z'),
  });
  return state;
}

/** A `planBatch` context on `project`, with a fresh tick unless `fields` gives one. */
export async function plannerTestContext(
  project: OrchestratorProject,
  fields: Partial<PlannerContext> = {},
): Promise<PlannerContext & { logger: SpyLogger }> {
  const localConfig = await project.localConfig();
  return {
    projectRoot: project.projectRoot,
    globalConfigFolderPath: project.globalConfigFolderPath,
    projectName: EXECUTOR_TEST_PROJECT,
    localConfig,
    maxParallelRun: localConfig.maxParallelRun ?? 1,
    owner: { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' },
    dueQueue: project.dueQueue,
    executionQueue: project.queue,
    tickState: fields.tickState ?? (await readPlannerTick(project)),
    state: createPlannerState(),
    logger: createSpyLogger(),
    runBranchDiscovery: inProcessBranchDiscovery,
    ...fields,
  } as PlannerContext & { logger: SpyLogger };
}
