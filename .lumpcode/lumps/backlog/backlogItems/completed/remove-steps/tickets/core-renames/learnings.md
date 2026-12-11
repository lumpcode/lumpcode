# Learnings

## Expected

`desc.yml` / `requirements.md` (stage `impl`, after `core-workflow-only`): remove `stepIndex` with no replacement from `CommandOutputEvent`, `HistoryEntry` (`kind` required as `'prompt' | 'shell' | 'workflow'`), the `CommandFn` input, `createWorkflowRuntime`, `systemdScopeUnitName` and the CLI consumers (transcript headers, `PresentOutputFnFactoryInput`); rename `stepWalkFailed` to `aborted` and `ExecuteStepsFailure*` to `RunLumpFailure*`. Acceptance: no `stepIndex` in core / CLI / recipes / dashboard source, an abort returns `reason: 'aborted'`, `check-types`, package tests and `test:e2e:ci` pass. No `testPlan.md`. `expect.yml` lists 32 files (core types, runtime, `runContextList`, `runLump`, systemd scope, their tests, and the CLI transcript, `PresentOutputFn` and test fixtures).

## Landed

Working tree, marker commit not created yet.

- Core types: `CommandOutputEvent.ts`, `HistoryEntry.ts`, `CommandFn.ts` (sessionId comment now "The prompt's agent session."), `index.ts`; `ExecuteStepsFailureData.ts` / `ExecuteStepsFailureReason.ts` deleted, `RunLumpFailureData.ts` / `RunLumpFailureReason.ts` created.
- Core code: `helpers/createWorkflowRuntime/main.ts` (no `workflowStepIndex`, no call counter, no `stepIndex` on events, history or `commandFn` calls), `utils/systemdScope/main.ts` (`lump-<lump>-<ctx>-<random>.scope`), `helpers/runContextList/main.ts` (`abortedFailure` / `isAbortError` / `ABORT_MESSAGE` / `contextFailure` replace the stepWalk names, reason `'aborted'`), `usages/runLump/main.ts`.
- Core tests: `runContextList/testing/{general,teardownOnFailure,timeoutAbort,orphanCleanup}.unit.test.ts`, `runLump/{unit,workflow}.unit.test.ts`, `createWorkflowRuntime/unit.test.ts`, `historyFile/unit.test.ts` (`stepIndex` replaced by `kind: 'shell'`), `systemdScope/unit.test.ts`, `liveStepIsolation/unit.test.ts`, `execBinary/unit.test.ts`, `types/typedVariables.types.test.ts`.
- CLI: `utils/lumpTranscriptFilePath/liveStepOutput.ts` (+ unit test; headers `── ctx · prompt · …` / `── ctx · shell · …`), `types/PresentOutputFn.ts`, `presets/commands/presentOutput.unit.test.ts`, `utils/createCliAgent/unit.test.ts`, `utils/ensurePresetCommandsInstalled/unit.test.ts`, `utils/killDaemonLeftovers/unit.test.ts`, `utils/runLumpFromJsConfig/unit.test.ts`.
- Validation: `npm run check-types` clean; core 257 passed (5 skipped), cli 1472, recipes 153 (after `npm run build`); `npm run test:e2e:ci -w=@lumpcode/cli` 50 passed.

## Gap

- `packages/apps/cli/src/e2e/harness/createE2eLoopMock.ts`: not touched, it held no `stepIndex` (the expect said "check only").
- Not in `expect.yml`: `core/src/types/typedVariables.types.test.ts` (imports `ExecuteStepsFailureData` and asserted the optional `kind` union with `'command'`; check-types fails otherwise) and `core/src/helpers/runContextList/testing/orphanCleanup.unit.test.ts` (one `stepWalkFailed` assertion).
- `stepIndex` still in CLI source, as `expect.yml` allows: the untyped `presets/commands/*.js` and `resolvePresetChatSession.js` (they read it for the steps-only `newChat` chat key), their tests (`session`, `extraArgs`, `resolvePresetChatSession` unit tests) and the preset-call fixtures `jsConfigToRunLumpInput/testing/testHelpers.ts`, `jsConfigToRunLumpInput/tsHooks.unit.test.ts` and `__fixtures__/global-config/commands/presets/*.js`. Acceptance criterion 1 holds only once `agent-command-module` rewrites the presets. `packages/apps/website/public/llms-full.txt` still mentions `stepIndex` / `stepWalkFailed`; that is the `docs` ticket.
- Line counts close to the estimates; `runContextList/main.ts` came in at -19/+17 (estimate -14/+10) because the four internal names were renamed on every use, and `liveStepOutput.unit.test.ts` at -18/+13 (estimate -14/+10).
- Tests that asserted distinct indexes for parallel calls now assert start labels (`workflow.unit.test.ts`) or the number of start events (`createWorkflowRuntime/unit.test.ts`).
