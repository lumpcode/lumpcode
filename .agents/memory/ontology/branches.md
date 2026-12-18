# Branches

- **Primary branch**: the integration branch from merged `project.json` / `local.json` (`primaryBranch` or the first exact entry of `primaryBranches`).
- **Discovery branch**: where a dedicated worker finds and schedules a lump (`discoveryBranch` / `discoveryBranches` on the lump, globs allowed).
- **Base branch**: where the lump's work branches off and where `finished` is read (`baseBranch`, string or `BaseBranchFn` in `packages/apps/cli/src/types/BaseBranchFn.ts`).
- **Work branch**: `lump/<lump>/<branchSuffix>` on a worker (`branchSuffix`: the context name when the LumpExecution holds one, else 8 characters of its id; fixed by the planner); the current branch in shared mode.
- **Line**: one lump on one discovery branch as branch discovery read it, the unit the planner ranks (`DiscoveredLine` in `packages/apps/cli/src/types/BranchDiscovery.ts`; `orchestration-rearch/types.md`, Planner).

Resolution rules: `domain/branch-resolution.md`.
