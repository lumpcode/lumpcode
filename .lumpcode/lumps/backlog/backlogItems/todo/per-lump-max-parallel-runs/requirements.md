# Requirements: Per-lump `maxParallelRuns`

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **10** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/cli` (primary), `@lumpcode/cli-types`, `@lumpcode/cli-utils` (`@lumpcode/core`, `@lumpcode/recipes`, `@lumpcode/dashboard` unchanged) |

## Problem statement and motivation

A worker's `maxParallelRun` caps executions across the whole project, and a lump's `maximumNumberOfConcurrentBranches` caps open remote branches plus active runs. Ephemeral maintenance lumps (`bugHunter`, `polisher`, `trimmer`, `writer`) want `maximumNumberOfConcurrentBranches: 2` (so two PRs can sit ready for review) while running **at most one execution at a time**, so Run B waits for Run A to push its `report.md` before starting:

- Lump `bugHunter` has `maximumNumberOfConcurrentBranches: 2` and ephemeral contexts on a 5-minute group while the worker runs `maxParallelRun: 2`.
- At `T=0`, Run A starts executing (takes 15 minutes).
- At `T=5m`, the group fires again and the planner sees `openBranches = 1 < 2` and a fresh ephemeral context name.
- So Run B starts in parallel with Run A before Run A has pushed its `report.md`, and both runs can pick the same bug.

Today the only workaround is setting worker-wide `maxParallelRun: 1`, which blocks unrelated lumps from running in parallel.

## Goals

- Allow a lump config to declare `maxParallelRuns?: number` (positive integer) to cap simultaneous queued and running `LumpExecution`s of that lump.
- Enforce `maxParallelRuns` in the shared planning queue builder (`buildPlanningQueues`) so both the worker planner and dedicated `lumpcode run` respect it consistently.
- Document the field in the lump config docs.

## Non-goals

- Changing `maximumNumberOfConcurrentBranches` semantics (open remote branches + active runs).
- Adding per-group concurrency caps or changing worker-wide `maxParallelRun`.
- Enforcing `maxParallelRuns` in `shared` mode (which has no execution queue).

## Proposed behavior and UX

### Lump config surface

One new optional field on `LumpJsConfig` (`packages/apps/cli/src/types/LumpJsConfig.ts` and `packages/apps/cli/cli-types`):

```ts
maxParallelRuns?: number;
```

- Validated in the lump config validator alongside `maximumNumberOfConcurrentBranches`: must be a positive integer (`>= 1`); invalid values (0, negative, float, non-number) fail validation with a clear message naming `maxParallelRuns`.
- Omitted means no per-lump parallel limit (bounded only by worker `maxParallelRun`, `maximumNumberOfConcurrentBranches`, and free contexts).

### Discovery & planning contract

`DiscoveredLine` (`packages/apps/cli/src/types/BranchDiscovery.ts`) carries `maxParallelRuns?: number` from the branch discovery child, right beside `maximumNumberOfConcurrentBranches?: number`.

`buildPlanningQueues` (`packages/apps/cli/src/utils/lumpExecutionPlanning/main.ts`) owns enforcement:

```ts
buildPlanningQueues(input: {
  lines: DiscoveredLine[];
  reserved: Map<LumpName, Set<ContextName>>;
  openBranches?: Map<LumpName, number>;
  activeRuns?: Map<LumpName, number>;
  demand?: Map<LumpName, number>;
  onCap?: (lumpName: LumpName) => void;
  onParallelCap?: (lumpName: LumpName) => void;
}): Map<LumpName, PlanningQueue>
```

- `activeRuns[lumpName]` is the count of `queued/` and `running/` `LumpExecution`s for `lumpName`, derived directly from `reservations.branches.get(lumpName)?.length ?? 0` (already computed under the context reservation lock by `readReservations` — both worker and dedicated `lumpcode run` executions count).
- Before adding each candidate entry to `queue`, if `best.line.maxParallelRuns !== undefined && activeRuns >= best.line.maxParallelRuns`, call `onParallelCap?.(lumpName)` and stop adding entries for that lump; otherwise increment `activeRuns` along with `branches`.
- Both `maximumNumberOfConcurrentBranches` and `maxParallelRuns` apply independently: whichever cap is hit first stops planning further entries for that lump.
- In `orchestratorPlanner/main.ts`, when a due item gets no entry because `maxParallelRuns` was hit, complete it as `nothingToDo` with message `maxParallelRuns reached for lump <lumpName>` (same pattern as `maximumNumberOfConcurrentBranches reached for lump <lumpName>`).
- In `runIndependentLumpExecution`, pass `activeRuns` from `reservations` into `buildPlanningQueues` and report clearly when `maxParallelRuns` prevents starting a run.

## Technical approach

1. Add `maxParallelRuns?: number` to `LumpJsConfig` (`packages/apps/cli/src/types/LumpJsConfig.ts` and `packages/apps/cli/cli-types`), JSON/Zod validation (`validateLumpJsConfig` / `lumpConfig.schema.json` if `maximumNumberOfConcurrentBranches` is listed there), and `DiscoveredLine` (`packages/apps/cli/src/types/BranchDiscovery.ts`).
2. Propagate `maxParallelRuns` from the loaded lump config into `DiscoveredLine` in branch discovery (`packages/apps/cli/src/utils/runBranchDiscovery/`).
3. Extend `buildPlanningQueues` (`packages/apps/cli/src/utils/lumpExecutionPlanning/main.ts`) with `activeRuns` and `onParallelCap`.
4. Pass `activeRuns` from `reservations` in `packages/apps/cli/src/utils/orchestratorPlanner/main.ts` and `packages/apps/cli/src/utils/runIndependentLumpExecution/`.
5. Update `packages/apps/cli/DOCS/config/lump.md` (and `packages/apps/cli/DOCS/start/worker.md` if `maximumNumberOfConcurrentBranches` is contrasted there).

## Testing strategy

- **Unit**: validation rejects `0`, `-1`, `1.5`, and non-numbers for `maxParallelRuns`, and accepts positive integers.
- **Unit (`lumpExecutionPlanning`)**: `buildPlanningQueues` caps queued entries at `maxParallelRuns - activeRuns`, triggers `onParallelCap`, and enforces the stricter of `maxParallelRuns` and `maximumNumberOfConcurrentBranches`.
- **Integration (`orchestratorPlanner`)**: a lump with `maximumNumberOfConcurrentBranches: 2` and `maxParallelRuns: 1` plans 1 execution when demand is 2, marks the second due item `nothingToDo` with `maxParallelRuns reached`, and plans the next execution once the first completes (even while the first branch remains open on the remote).

## Docs updates

- Document `maxParallelRuns` right next to `maximumNumberOfConcurrentBranches` in `packages/apps/cli/DOCS/config/lump.md`, contrasting active parallel runs vs open remote branches.

## Acceptance criteria

- `maxParallelRuns` is accepted on `LumpJsConfig` (`defineConfig`), validated as a positive integer, and rejected with a clear error otherwise.
- With `maximumNumberOfConcurrentBranches: 2` and `maxParallelRuns: 1` on a worker with `maxParallelRun: 2`, at most 1 execution of that lump runs at a time, and a second branch can open once the first execution finishes (while the first branch is still open).
- Both the worker planner (`orchestratorPlanner`) and dedicated `lumpcode run` enforce `maxParallelRuns` through `buildPlanningQueues` (no duplicate reservation counting outside `readReservations`).
- `npm run build`, `npm run check-types`, `npm run lint`, and `@lumpcode/cli` unit + E2E tests pass.
