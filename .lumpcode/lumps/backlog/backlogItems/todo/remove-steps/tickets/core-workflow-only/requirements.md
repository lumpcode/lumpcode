# Requirements: remove-steps / core-workflow-only

| Field | Value |
| --- | --- |
| **Ticket** | `core-workflow-only` · priority **23** · stages `impl` |
| **Depends on** | `json-configs` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

With no consumer of steps left, `@lumpcode/core` runs one workflow per context.

## Scope

- `RunLumpInput.workflow` is required; `steps` is gone.
- `executeStepsForContextList` becomes `runContextList` (folder included): a per-context workflow run that keeps the context loop, workspaces, setup and teardown, abort and timeouts, history, output events, commit, push and `ContextResult`.
- Deleted: `collectStepsForContext`, `workflowToSteps`, `isWorkflowStep`, `continueOnError`, the `postCommandExecFn` path, and the step types `Step`, `Steps`, `PromptFn`, `PromptFnInput`, `PromptFnOutput`, `PostCommandExecFn`.

## Out of scope

- `stepIndex`, `stepWalkFailed` and the `ExecuteStepsFailure*` names (`core-renames`).
- `contextRunState`, `CommandFn`'s `stepVariables`, the `StepVariables` name.

## Acceptance criteria

1. The workflow tests pass unchanged except assertions on step internals.
2. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
