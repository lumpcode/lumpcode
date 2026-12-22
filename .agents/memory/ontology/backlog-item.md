# Backlog item and ticket

A folder under `.lumpcode/lumps/<lump>/backlogItems/todo/<name>/` containing `desc.yml` (`BaseBacklogItem` in `packages/recipes/src/types/BacklogTypes.ts`; `FeatureBacklogItem` in `packages/recipes/src/recipes/featureBacklog/types.ts`; schemas `packages/recipes/schemas/{backlogDesc,featureBacklogDesc}.schema.json`). Moves to `completed/<name>/` with `completedAt` when done.

- **Ticket**: child item at `todo/<parent>/tickets/<ticket>/`; the umbrella parent completes only once every ticket finishes.
- **Sibling files**: `requirements.md`, `testPlan.md`, `expect.yml` (scope contract), and `learnings.md` (`capture-learnings`). Completed umbrellas mined into memory carry `learntFrom: true`.
- **Parking (`keep/<name>/`)**: recipes ignore `keep/` completely (no execution, no `dependsOn` check); move back to `todo/` and fix `dependsOn` to schedule again.

Recipe rules: `domain/recipes.md`; authoring conventions: `code-conventions/agent-skills.md`.
