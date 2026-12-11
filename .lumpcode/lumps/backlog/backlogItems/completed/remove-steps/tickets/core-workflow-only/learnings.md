# Learnings

## Expected

`desc.yml`, `requirements.md` and `expect.yml` (stage `impl` only, no `testPlan.md`): `@lumpcode/core` runs one workflow per context. `RunLumpInput.workflow` is required and `steps` is gone. `executeStepsForContextList` becomes `runContextList`, folder included, and keeps the context loop, workspaces, setup and teardown, abort and timeouts, history, output events, commit, push and `ContextResult`. Deleted: `collectStepsForContext`, `workflowToSteps`, `isWorkflowStep`, `continueOnError`, the `postCommandExecFn` path, and the types `Step`, `Steps`, `PromptFn*` and `PostCommandExecFn`. `stepIndex`, `stepWalkFailed` and `ExecuteStepsFailure*` stay for `core-renames`. The step-walk tests are deleted and the context-loop behavior is covered again with workflows under `runContextList/testing/`.

## Landed

Working tree, no marker commit yet.

- Engine: `packages/core/src/helpers/executeStepsForContextList/` renamed to `helpers/runContextList/` (`main.ts`, `index.ts`). `runContextList` takes `workflow` and `timeoutMillis` and runs a single `createWorkflowRuntime` call with `workflowStepIndex: 0`. The step walk, `WalkStep`, `awaitUnlessAborted` and the per-step `execBinary` path are gone. Every path now sets the context record, so `recordContext` became one push. An abort that lands during `setupFn` skips the workflow and records `aborted`. Exported names: `RunContextListParams`, `RunContextListResult`. 447 lines (estimate +470).
- `helpers/index.ts` exports `runContextList` and drops `collectStepsForContext`.
- Deleted folders: `helpers/collectStepsForContext/` and `helpers/workflowToSteps/`, tests included. Deleted types: `types/Step.ts`, `Steps.ts`, `PromptFn.ts`, `PostCommandExecFn.ts`, and their 4 lines in `types/index.ts`.
- `usages/runLump/main.ts`: `workflow: WorkflowFn` is required. Without it the run fails with `RunLumpInput needs a workflow.`. The "not both" check, `workflowToSteps` and the step wording in the doc comments are gone. The wrapped message is now `Failed to run the context list.`
- Tests:
  - `runContextList/testing/general.unit.test.ts` (499 lines): history, workflow input and workspace, env, context logging, several contexts per branch with `ContextResult`, setup-workspace failure, the git hooks, `afterExec`, the output events (`workflowEnd`) and `contextRunStateList`.
  - `teardownOnFailure.unit.test.ts` (268 lines): F1–F3, N1 (`workflowNotPushed`), W1–W3, G1, O1, O2, M1.
  - `timeoutAbort.unit.test.ts` (227 lines): per-call shell timeout, the workflow deadline, a signal abort during a shell call, a signal abort during an agent prompt, an already-aborted signal, an abort during `setupFn`.
  - `orphanCleanup.unit.test.ts` (107 lines) and `testHelpers.ts` (93 lines, adds `contextListParams`, `shellWorkflow`, `throwingWorkflow`).
  - `usages/runLump/unit.test.ts`: steps became workflows. R1 now reaches `stepWalkFailed` through an aborted signal, and a new case covers a missing workflow.
  - `usages/runLump/workflow.unit.test.ts`: the "not both" case and the three steps-lump cases are dropped.
  - `types/typedVariables.types.test.ts`: the C1/C3/C4 step and PostCommandExecFn cases and the "public Step keys" case are dropped. C5, C7 and C8 pass `workflow`. A new case asserts that `workflow` is required and `steps` is absent.
- Validation: `npm run check-types` passes. Tests pass in core (257), cli (1472), recipes (153), cli-utils (64) and dashboard (21). `npm run test:e2e:ci -w=@lumpcode/cli` passes (50); the script is in the cli package, not at the repo root. The two core suites that import `@lumpcode/core` need `npm run build` first in a fresh worktree.

## Gap

- Not in `expect.yml`: deleted `packages/apps/cli/src/types/LumpJsConfigStep.ts` and `LumpJsConfigPostCommandExecFn.ts` and their 2 lines in `packages/apps/cli/src/types/index.ts`. The `cli` ticket left them orphaned (no importers). They imported core's `Step`, `PromptFn` and `PostCommandExecFn`, so `check-types` would fail without the deletion.
- `workflow.unit.test.ts` lost 86 lines, not the estimated 30. The three steps-lump cases ("pushed context result for a steps lump", "step-walk failure on a steps lump", "30 minute default for a steps lump") were step internals, so they went too.
- The old S6 case (an abort while a hung `postCommandExecFn` was running unwinds the walk) has no workflow equivalent. A workflow that awaits a promise that never settles is not raced against the abort, which matches the workflow path before this ticket. Authors get `signal` for their own async work.
- `testHelpers.ts` is 93 lines (estimate 65) because of the shared `contextListParams` builder. The test files came in under their estimates as a result.

