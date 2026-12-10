# Requirements: remove-steps / core-renames

| Field | Value |
| --- | --- |
| **Ticket** | `core-renames` · priority **24** · stages `impl` |
| **Depends on** | `core-workflow-only` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions, messages and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

Remove the last step vocabulary from core's public types.

## Scope

- `stepIndex` is removed with no replacement, as in the umbrella's table: events, `HistoryEntry` (`kind` required), `CommandFn` input, `createWorkflowRuntime`, `systemdScopeUnitName`, and the CLI consumers (`liveStepOutput` headers, `PresentOutputFn`).
- `stepWalkFailed` becomes `aborted`; `ExecuteStepsFailureReason` / `ExecuteStepsFailureData` become `RunLumpFailureReason` / `RunLumpFailureData`; the CLI's reason check follows.

## Out of scope

- The presets' session fallback (`agent-command-module`).

## Acceptance criteria

1. No `stepIndex` in core, CLI, recipes or dashboard source.
2. An abort returns `reason: 'aborted'`.
3. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
