# Learnings

## Expected

`desc.yml` and `requirements.md` (impl stage only) asked for a prefactor with no product change. Every CLI test, shared fixture and E2E harness piece that runs a `config.json` lump or a `prompt` / steps lump moves to a `config.ts` workflow lump (`agent.prompt`, `shell`), written through one shared helper (`src/testing/runnableLumpConfigTs.ts`, `writeRunnableLumpConfigTs`). Assertions keep their meaning. Tests whose subject is steps or JSON loading stay as they are. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass. There is no `testPlan.md`. `expect.yml` lists 37 files, with per-file `-`/`+` estimates and symbols.

## Landed

The working tree. The marker commit does not exist yet. All paths are under `packages/apps/cli/src/`.

- New: `testing/runnableLumpConfigTs.ts` (+54) exports `MINIMAL_RUNNABLE_LUMP_CONFIG` (`contextListJson: []`, `command: 'copilot'`), `runnableLumpConfigTsSource`, `writeRunnableLumpConfigTs` and `DEFAULT_RUNNABLE_WORKFLOW_SOURCE`. The default workflow sends one `agent.prompt('E2E <NAME>')`. When the call fails, it returns `{ succeeded: false, push: false }`. `testing/runnableLumpConfigTs.unit.test.ts` (+83) covers it. `testing/index.ts` exports it and drops `MINIMAL_RUNNABLE_LUMP_JSON`.
- Deleted: `utils/writeLumpConfigJson/` (`main.ts`, `index.ts`, `unit.test.ts`) and its line in `utils/index.ts`.
- Shared fixtures:
  - `testing/multiBranchFixtures.ts`: `writeMinimalLump` and `createIntegrationBranch` both write through `writeRunnableLumpConfigTs`. The `configJson` field is gone.
  - `testing/createDaemonCommandTestProject.ts` and its test.
  - `testing/tsLumpFixtures.ts`: the `LUMP_PLAN_*` fixtures become `command` + `workflow`.
- Unit tests:
  - Import swaps: `resolveInspectBaseBranch`, `discoverLoadableLumpNames`, `validateDaemonLaunch`, `resolveTargetLumpNames`.
  - `runLumpFromLumpName`: W1 and C no longer rewrite the JSON.
  - `lump-status` (W3 no longer rewrites the JSON), `context-status`.
  - `start/testing/general`, `lump-plan`, `planLumpFromJsConfig`.
  - `runLumpFromJsConfig`, `scoreDedicatedLumpLine`, `ensurePresetCommandsInstalled`, `setup/testing/resume`.
- E2E harness:
  - `createE2eAgentCommandModule.ts`: `defaultE2eLumpConfigJson` is replaced by `defaultE2eLumpConfigTs`.
  - `createE2eProject.ts`: a default lump is written as `config.ts`. New spec field `workflowSource`. `configJson` keeps the legacy JSON defaults, for TS-S3 only. `writeE2eLumpFixture` writes `config.ts`.
  - `createE2eLoopMock.ts`: a workflow loop that runs `shell('echo ok')` once per attempt. The marker stays `attempts:4`.
- E2E scenarios: `run-scenarios` (RUN-S3, S7, and S9 through `workflowSource`), `ts-config-scenarios` (S2, both configs of S5, S11; S3 is unchanged), `daemon-scenarios`, `project-local-config`, `multi-base-branches`.
- Results: check-types passes. CLI tests: 193 files and 1538 tests pass. `test:e2e:ci`: 11 files and 51 tests pass.

## Gap

- Line counts were close to the estimates. Larger than estimated:
  - `ensurePresetCommandsInstalled/unit.test.ts`: -74/+84 against -30/+45.
  - `runnableLumpConfigTs.unit.test.ts`: +83 against +75.
  - `createE2eProject.ts`: -21/+38 against -25/+30.
  - `planLumpFromJsConfig/unit.test.ts`: -30/+41 against -20/+30.
- Smaller than estimated: `createE2eLoopMock.ts`, -46/+17 against -45/+28.
- `testing/index.ts` also exports `DEFAULT_RUNNABLE_WORKFLOW_SOURCE`. `expect.yml` does not list that symbol. `createE2eAgentCommandModule.ts` imports it so the E2E default `config.ts` uses the same workflow.
- No file outside `expect.yml` was touched. Every listed file is in the diff.

## Adjustments

- The default workflow source is typed `({ context, agent }: any)`. E2E AP2 type-checks lumps under `.lumpcode/tsconfig.json` in strict mode, and the untyped destructured parameters failed with TS7031. This source is only ever written into `config.ts`.
- The cursor preset's `setup` runs `cursor-agent create-chat`. To read the preset `commandFn` through `createAgent`, the cursor cases in `ensurePresetCommandsInstalled` put a fake `cursor-agent` on PATH that prints `test-chat-id`. They then assert `--resume test-chat-id` from the real session path. The copilot cases assert `--session-id` against the session id that setup created, instead of a hard-coded `test-session-id`.
- The W2 case in `planLumpFromJsConfig` writes its lump without a top-level `command`, so the project's `command` still applies. The old fixture's `commandFn` sat inside `prompt` and did not count as a lump command.
- The `prompts`-depth case in `planLumpFromJsConfig` writes its own `prompt` config inline. The `cli` ticket deletes that case.
