# Requirements: remove-steps / recipes

| Field | Value |
| --- | --- |
| **Ticket** | `recipes` · priority **20** · stages `impl` |
| **Depends on** | `test-fixtures` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

`@lumpcode/recipes` keeps only workflow recipes and kit helpers.

## Scope

- Delete the steps recipes and helpers listed in the umbrella's "Recipes" section, with their option types.
- `setTaskDone` absorbs the logic of `folderSetTaskDoneStep`.
- `featureBacklog`'s default prompts are typed `(input: FeatureBacklogPromptInput<V>) => string`, with no fake `stepIndex` / `contextRunState`.
- This repo's callers of those prompts follow: `.lumpcode/helpers/learningsPrompts.ts` drops its `PromptFn` wrapper, and `.lumpcode/lumps/backlog/config.ts` drops `stepIndex` / `contextRunState` from `stagePrompt`.

## Out of scope

- Core's step types (deleted by `core-workflow-only`).
- `parseFeatureWorkflow` (the `desc.yml` `workflow` alias) stays.

## Acceptance criteria

1. No `…Steps` / `…Step` symbol, `shellCommand` or `resolveImplValidateCommand` exported.
2. The workflow recipes' tests pass unchanged; every repo lump passes `lump-plan`; `npm run check-types` passes (it covers `.lumpcode`).
