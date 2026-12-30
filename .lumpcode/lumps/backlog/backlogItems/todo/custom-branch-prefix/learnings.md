# Learnings

## Expected
`desc.yml` stages `[testImpl, impl]`; `requirements.md` and `expect.yml` (there is no `testPlan.md`) ask for a single project-only `branchPrefix` in `project.json` (default `lump/`). It must be validated against git refname segment rules and against overlap or D/F collisions with `primaryBranch`, `projectBaseBranch` and `primaryBranches`, on both standalone and merged config. It resolves through `resolveBranchPrefix` / `resolveBranchPrefixForProject` (dedicated: `originPrimary`, falling back to disk; shared: disk; else `lump/`) at the async leaf owners, and is wired into the branch helpers, counting, `clean`, `pruneLocalBranches`, `removeExecutionWorktree` and `openPr`. Test files named in `expect.yml`: `readProjectLocalConfig`, `resolveBranchPrefix`, `lumpBranchName`, `lumpBranchGlob`, `getLumpWorktreePath`, `isReachableFromNonLumpRemoteHead`, `countOpenLumpBranches`, `pruneLocalBranches`, `commands/clean`, the new `runLumpFromJsConfig/customBranchPrefix.integration.test.ts`, and recipes `openPr`.

## Landed
testImpl stage (marker commit not created yet). Every new test is `it.skip` / `it.skip.each`:
- `packages/apps/cli/src/utils/resolveBranchPrefix/main.ts`, `index.ts`: throwing `not implemented` stubs for `resolveBranchPrefix` and `resolveBranchPrefixForProject` (not yet exported from `utils/index.ts`; left for impl).
- `packages/apps/cli/src/utils/resolveBranchPrefix/unit.test.ts`: tests the default and override, dedicated `originPrimary` winning over disk, disk fallback when `origin/main` has no `project.json`, shared mode reading disk, and `lump/` when config is missing.
- `packages/apps/cli/src/utils/readProjectLocalConfig/unit.test.ts`: tests a multi-segment value carried through the merge, the invalid-segment matrix on `projectJsonConfigSchema`, `local.json` rejection, and the overlap/D/F matrix (including through `projectBaseBranch` and `*`). It also checks that the default `lump/` prefix is validated when `branchPrefix` is omitted, that the `release/bot/` sibling namespace is allowed, and that a merged `project.json` prefix vs `local.json` `primaryBranches` is rejected, then accepted after switching to a disjoint primary.
- `lumpBranchName`, `lumpBranchGlob`, `getLumpWorktreePath` (accept plus mismatch throw), `isReachableFromNonLumpRemoteHead` (ref classifier plus real-git reachability) unit tests: one custom-prefix case each.
- `countOpenLumpBranches/unit.test.ts`: heads under `auto/` stay open while only `origin/auto/...` holds them, `lump/` heads are ignored, and a merged `auto/` head is not counted.
- `pruneLocalBranches/integration.test.ts`: explicit `branchPrefix` case, plus auto-resolution from a committed `project.json`. Both spare `lump/*` and local-only branches.
- `commands/clean/unit.test.ts`: disk-fallback case (the `project.json` is uncommitted). Covers glob cleanup and `--contextName` cleanup under `auto/`, sparing `lump/*` and `feature/*`.
- `runLumpFromJsConfig/customBranchPrefix.integration.test.ts`: a committed `"branchPrefix": "auto/"` flows through `lump-plan` depth `plan` (branch name, then a `tooManyOpenBranches` skip after the run), a dedicated run pushing `auto/prefixed/ctx-a`, and `clean`, sparing `feature/keep`. Also covers `removeExecutionWorktree` auto-resolution, which deletes the `auto/` branch and keeps a `lump/` one.
- `packages/recipes/src/kit/openPr/integration.test.ts`: `lumpName` inferred from `auto/backlog/foo`.

Every case was checked red with the skips removed, each failing for the intended reason (schema rejects the key, stub throws, or the prefix is ignored). The integration flow went green under the default prefix. `tsc` (cli, recipes) and eslint are clean.

## Gap
- No tests for `transcript`, `worker-status`, `dashboard`, `readWorkerStatus`, `orchestratorPlanner`, `planIndependentLumpExecution` or `buildContextStatusRecord`. `expect.yml` lists no tests for them either, and the resolver and leaf-owner tests cover the shared logic. E2E is left for impl.
- Line counts are under the estimates (for example, `customBranchPrefix.integration.test.ts` is 106 lines and `readProjectLocalConfig` +83).

## Adjustments
- Recipes typechecks `integration.test.ts`, so the `openPr` test passes `branchPrefix` through a spread (`...custom`). This keeps `tsc` green before `OpenPrInput.branchPrefix` exists. Inline it during impl. CLI test files are excluded from `tsc` and from Vitest typecheck, so they call the new parameters directly.
- `lump-plan --plan` is covered through `planLumpFromJsConfig({ depth: 'plan' })`, not by spawning the command.
