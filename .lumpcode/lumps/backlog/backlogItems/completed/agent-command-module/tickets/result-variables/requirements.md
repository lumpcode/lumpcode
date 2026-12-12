# Requirements: agent-command-module / result-variables

| Field | Value |
| --- | --- |
| **Ticket** | `result-variables` · priority **23** · stages `impl` |
| **Depends on** | `module-type` |
| **Contract** | [`../../requirements.md`](../../requirements.md): the umbrella's decisions and types apply; this file does not restate them |
| **Scope contract** | [`expect.yml`](expect.yml) |

## Goal

No `StepVariables` left. The type parameter that typed the workflow result's `variables` is `RV extends JsonObject`.

## Scope

- Delete `StepVariables`. `SV` becomes `RV extends JsonObject` in `WorkflowResult`, `WorkflowFn`, `HistoryEntry`, `ContextResult`, `RunLumpInput`, `runLump`, `runContextList`, `createWorkflowRuntime`, `LumpJsConfig`, both `defineConfig`, `Recipe` and the recipe factories; it goes everywhere else.
- The workflow history entry's `stepVariables` field becomes `variables`.
- cli-utils: `<Preset>PresetOptions` (`{ permissions?: <Preset>AgentPermissions; outputDetail?: OutputDetail }`) added; `*PresetStepVariables` and `PresetSessionStepVariables` deleted; `*PresetLumpVariables` stay until `agent-config`.
- This repo's `.lumpcode/` template, helpers and lumps follow (no `CursorPresetStepVariables` argument).

## Out of scope

- Behavior changes. This ticket renames and deletes types; the only runtime change is the history field name.
- Docs (`docs`).

## Acceptance criteria

1. No `StepVariables`, `SV`, `*PresetStepVariables` or `PresetSessionStepVariables` in the published packages or `.lumpcode/`.
2. A type test shows `WorkflowResult<RV>` types `variables`.
3. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass.
