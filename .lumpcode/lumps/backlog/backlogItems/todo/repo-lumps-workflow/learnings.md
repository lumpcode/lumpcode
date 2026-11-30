# Learnings

## Expected

`desc.yml` asks for the nine hand-written lumps (`autoTriage`, `polisher`, `writer`, `trimmer`, `bugHunter`, `abstractionFinder`, `abstractionImplementer`, `ideasToBacklog`, `presetSmoke`) to become an `async workflow({ agent, shell })` inside the template's `defineLump`, using `retryUntilGreen`, `requireArtifact`, and `mustSucceed` instead of steps. After that, no repo lump uses `steps`, `prompt`, or a `…Steps` export. Shared lump code lives in `.lumpcode/templates/` or `.lumpcode/helpers/`. Each lump lists the same contexts in `lump-plan` before and after. Update `.agents/memory/domain/repo-lumps.md`. Stages are `req` then `impl`. Depends on `workflow-api-recipes` and `repo-templates`.

This stage writes that plan as `requirements.md`: problem, goals, non-goals, user stories, behavior, technical approach, docs, and acceptance criteria. No testing strategy. No `testPlan.md` or `expect.yml` on this item. Do not edit `desc.yml`. Do not implement the rewrite.

## Landed

No marker commit for this stage. Files this stage wrote:

- `.lumpcode/lumps/backlog/backlogItems/todo/repo-lumps-workflow/requirements.md`
- `.lumpcode/lumps/backlog/backlogItems/todo/repo-lumps-workflow/learnings.md`

`requirements.md` is the landed plan. It names the nine configs, the kit mapping (`maxAttempts: 2`, `requireArtifact` for `writer`, `mustSucceed` for the auto-triage withhold), what `defineLump` owns, the move of the cloud-agent launcher into `.lumpcode/helpers/`, deletion of `presetSmoke/testconfig.ts`, and the `repo-lumps.md` update. `desc.yml` was not edited.
