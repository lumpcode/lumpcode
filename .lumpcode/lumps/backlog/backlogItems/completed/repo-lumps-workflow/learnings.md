# Learnings

## Expected
`desc.yml`: every hand-written lump under `.lumpcode/lumps/` becomes an `async workflow({ agent, shell })` on the template's `defineLump`, using `retryUntilGreen`, `requireArtifact`, and `mustSucceed`. Afterward no repo lump uses `steps`, `prompt`, or a `…Steps` export. Shared lump code lives in `.lumpcode/templates/` or `.lumpcode/helpers/`. `lump-plan` lists the same contexts. Update `.agents/memory/domain/repo-lumps.md`. Depends on `workflow-api-recipes` and `repo-templates`.

`requirements.md`: the per-lump wrapper table, the workflow results, `explanationWorkflow` (then delete `explanationPrBody.ts`), export `isUnblockedIdea` from `workerQueue.ts`, drop `registerCommands` and the 2 hour timeouts, delete `presetSmoke/testconfig.ts`. `ideasToBacklog` stays on `defineConfig`. Tests: extend `repoLumps.unit.test.ts` for `run: 'workflow'` and no warnings; add `scripts/explanation-workflow.unit.test.mjs`; `repo-template` and `manual-req-todo` stay green; `npm run check-types`. No `packages/` product change. No `testPlan.md` or `expect.yml` on this item.

## Landed
Working tree only. The marker commit for this stage does not exist yet.

- `.lumpcode/helpers/explanationWorkflow.ts` (added)
- `.lumpcode/helpers/explanationPrBody.ts` (deleted)
- `.lumpcode/helpers/workerQueue.ts` (`isUnblockedIdea` exported)
- `.lumpcode/lumps/{autoTriage,bugHunter,polisher,trimmer,writer,presetSmoke,ideasToBacklog,abstractionFinder,abstractionImplementer,backlog,qol,bugfixes,docs}/config.ts`
- `.lumpcode/lumps/ideasToBacklog/launchIdeasCloudAgent.ts`
- `.lumpcode/lumps/presetSmoke/testconfig.ts` (deleted)
- `.agents/memory/domain/repo-lumps.md`
- `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts`
- `scripts/explanation-workflow.unit.test.mjs` (added)
- `.lumpcode/lumps/backlog/backlogItems/todo/repo-lumps-workflow/learnings.md` (this file)
