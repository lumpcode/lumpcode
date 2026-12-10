# Learnings

## Expected

`desc.yml` / `requirements.md` (ticket `recipes`, stage `impl`, umbrella `remove-steps`): `@lumpcode/recipes` keeps only workflow recipes and kit helpers. Delete `featureBacklogSteps`, `backlogSteps` (+ `backlogRecipe`), `abstractionFinderSteps`, `abstractionBacklogSteps`, `retryUntilGreenSteps`, `getValidationLoopSteps` (+ `getRecursiveSteps`), `requireArtifactStep`, `setTaskDoneStep`, `folderSetTaskDoneStep`, `shellCommand`, `resolveImplValidateCommand` and their option types. `setTaskDone` absorbs `folderSetTaskDoneStep`'s move. `featureBacklog`'s default prompts are typed `(input: FeatureBacklogPromptInput<V>) => string`, with no fake `stepIndex` / `contextRunState`. `.lumpcode/helpers/learningsPrompts.ts` drops its `PromptFn` wrapper and `.lumpcode/lumps/backlog/config.ts` `stagePrompt` stops passing `stepIndex` / `contextRunState`. Acceptance: none of those symbols exported; workflow recipe tests pass unchanged; every repo lump passes `lump-plan`; `npm run check-types` passes. `parseFeatureWorkflow` and core's step types stay. No `testPlan.md`. `expect.yml` lists 44 files with line estimates.

## Landed

Working tree, no marker commit yet. Every file in `expect.yml` changed, and no other file:

- Deleted folders: `packages/recipes/src/kit/{getValidationLoopSteps,retryUntilGreenSteps,requireArtifactStep,setTaskDoneStep,folderSetTaskDoneStep,shellCommand,resolveImplValidateCommand}/` and `packages/recipes/src/recipes/{featureBacklogSteps,backlogSteps,abstractionFinderSteps,abstractionBacklogSteps}/`. Each file's deleted line count matches the estimate within one line.
- `packages/recipes/src/kit/setTaskDone/main.ts` (+146 / −19): the move logic is now plain async code. It covers the `BACKLOG_ITEM_DIR` path or the `todo/<TASK_NAME>` fallback, the `completedAt` stamp, the umbrella merge (module-private `mergeDirectoryContents` / `mergeTodoUmbrellaParentIntoCompleted`), and the already-exists warnings. It adds an optional `nameVarName`.
- `packages/recipes/src/kit/setTaskDone/unit.test.ts` (+227 / −23): 12 cases that carry over `folderSetTaskDoneStep`'s cases (ticket path, umbrella merge, leftover tickets, file conflict, missing item, missing variables) and add cases for the `TASK_NAME` fallback, `itemsDirVarName` and a `BACKLOG_ITEM_DIR` outside `todo/`.
- `kit/index.ts`, `kit/kit.types.test.ts`, `recipes/index.ts`, `recipes/backlog/{index,types}.ts`, `recipes/featureBacklog/{types,defaultPrompts,main,main.unit.test,stages.unit.test}.ts`, `recipes/recipes.types.test.ts`: steps exports, types, imports and assertions removed. The default prompts are now `DefaultPrompt = (input: FeatureBacklogPromptInput) => string`.
- `.lumpcode/helpers/learningsPrompts.ts`: `asWorkflowPrompt` deleted; the defaults go straight to `withLearnings`. `.lumpcode/lumps/backlog/config.ts`: `stagePrompt` calls `promptFn(input)`.

Validation:
- `npm run test -w=@lumpcode/recipes`: 153 tests pass.
- `npm run check-types`: exits 0.
- `lump-plan`: passes for all 13 lumps in `.lumpcode/lumps/`. This needs the main checkout's `.lumpcode/local.json`, which was copied in for the run and then removed.
- The CLI's authoring-package / `lump-plan` / `lump-create` / `setup` unit tests pass.
- The built package exports no `…Step(s)`, `shellCommand`, `resolveImplValidateCommand`, `backlogRecipe` or `getRecursiveSteps`.

## Gap

- `featureBacklog/main.ts` changed +10 / −20 against an estimate of +4 / −10. `promptText` now builds one `{ context, lumpVariables }` input for both the override and the fallback, and adds a local `DefaultPrompt = typeof defaultReqPrompt` alias.
- `setTaskDone/unit.test.ts` changed +227 / −23 against an estimate of +250 / −0. The two existing cases were rewritten onto a shared `beforeEach` fixture rather than kept as they were.
- In `setTaskDone`, `mergeDirectoryContents` and `mergeTodoUmbrellaParentIntoCompleted` are module-private, not exported.
- The default prompt type is the non-generic `(input: FeatureBacklogPromptInput) => string`, not generic in `V`. It is still assignable where a `FeatureBacklogPromptInput<V>` prompt is expected, because the prompts only read `context`.
- `setTaskDone` now returns a `message` when it skips (item missing or destination exists). It still returns `succeeded: true` in both cases, and `backlog` ignores the result as before.
- The missing-item error message changed from `folderSetTaskDoneStep: … and either BACKLOG_ITEM_DIR or TASK_NAME …` to `setTaskDone: context "…" must set either BACKLOG_ITEM_DIR or TASK_NAME to the item to move`. The missing-items-dir message is unchanged.
