# Learnings

## testImpl stage

### Expected

`desc.yml`, `requirements.md` and `expect-test.yml` (no `testPlan.md`). Tests come first and stay skipped until impl:

- Layering on the lump's `agent`: `resolveAgentCallSettings` takes `lump` instead of `lumpVariables`; `createCliAgent` takes `agent` instead of `defaultCommand`. `createSession` gets `agent.model`.
- A guard: `lumpVariables { model, extraArgs, agentPermissions, outputDetail }` reach no call setting and no `createSession`.
- `applyLumpConfigDefaults` fills `agent.command` (lump > local > project).
- Load checks: `command` in `REMOVED_IN_0_12`, `AGENT_COMMAND_FILE_PATH`, `invalidAgentMessage(key)`.
- Typed `agent.options` (a preset tag, an imported module, a custom tag), and the preset option types in `cli-types`.
- `lump-plan` text and `--json` show the resolved agent.
- Integration on temporary config folders: a preset tag and an imported module as `agent.command`, typed options reaching the module, a file path failing.
- Every test that sets the lump's `command` or the preset `lumpVariables` keys moves to `agent`.

### Landed

The marker commit for this stage does not exist yet. These are working-tree changes, test files only (plus the shared test fixture `src/testing/runnableLumpConfigTs.ts`), with no production code changed.

**Skipped (`// agent-config: unskip in the impl stage.`).** 61 tests outside E2E, each checked red when unskipped, plus five E2E scenarios (not run):
- `resolveAgentCallSettings/unit.test.ts`: rewritten on `lump` (the whole suite). The function is read through a cast to the new input. Includes a case where `lumpVariables` passed beside the layers reach nothing.
- `createCliAgent/unit.test.ts`: the `agent.prompt()` session's `createSession` model, the lump/session/call layering, `agent.options.permissions` kept under a call `outputDetail`, `agent.model` reaching `createSession` for `prompt()` and `session()`, and the guard.
- `applyLumpConfigDefaults/unit.test.ts`: D1, D6, D7 and D8 on `agent.command`; filling the command into a lump agent that has only `model` / `extraArgs` / `options`.
- `validateLumpJsConfigFields/unit.test.ts`: `describe('load checks (agent-config)')` covers:
  - the `command` entry after `contextOptionsFn`;
  - a tag or a module `command` failing with `command (agent: { command })`, alone or with `steps`;
  - `AGENT_COMMAND_FILE_PATH` with its exact text, for `./agents/x.js`, `.ts` and `agents/x.js`;
  - `invalidAgentMessage` for `agent` `'x'`, `null`, an array; `command` `3`, `''`, a bare function, an object without `command`; `model` `1`; `extraArgs` `'--a'` and `['--a', 1]`; `options` `[]` and `'plan'`.

  Both new exports are read through the module namespace.
- `workflowAgentSessions.integration.test.ts` (whole suite):
  - the three cases on `agent: { command }`; the tiered case on `agent.options.permissions`, with a new call that overrides `permissions`;
  - new: `lumpVariables.agentPermissions` / `model` / `extraArgs` alone give the module `options: {}`;
  - new: a module file imported and passed as `agent.command` gets `agent.options`;
  - new: `agent.session('./agents/x.js')` throws `AGENT_COMMAND_FILE_PATH`.
- `fileReferences.unit.test.ts`: a file path `agent.command` fails `validateLumpJsConfigFields` with `AGENT_COMMAND_FILE_PATH`, and the same fixture module imported and passed runs. The two old file-reference cases are deleted, since that code is removed.
- `ensurePresetCommandsInstalled/unit.test.ts`: the preset resolution suite on `agent`. `cursorConfigDir` and copilot's `writablePaths` move to `agent.options.permissions`.
- `planLumpFromJsConfig/unit.test.ts`: W2 on `agent.command` and `plan.agent`. New `describe('plan.agent')`:
  - lump `{ command, model }`;
  - project `command` with the lump's `model`;
  - local over project;
  - a module gives `{ module: true, model }`;
  - `options` and `extraArgs` copied as JSON;
  - no agent key when no layer sets one.
- `commands/lump-plan/unit.test.ts`, on a real lump folder:
  - the text line after `disabled:` is `agent: cursor (model m)` or `agent: imported module`;
  - `--json` `data.agent` in dedicated (discovery child) and shared mode;
  - a lump with `command` fails with the removed-fields line.
- `runLumpFromLumpName/unit.test.ts` W1: the project command reaches `jsConfig.agent.command`.
- Scaffolds:
  - `lump-create/unit.test.ts`: a new case expects `agent: { command: "<DEFAULT_STUB_COMMAND>" }`, and the shipped-tag case now reads `agent.command`.
  - `setup/testing/jsTsStubs.unit.test.ts`: a new js/ts case expects `agent: { command: "cursor" }`.
- `src/types/LumpAgentConfig.types.test.ts` (new): runtime-compiled probes (the `semanticErrors` pattern) for:
  - claude-code `bypassPermissions` accepted; `'bogus'`, an unknown options key, a wrong cursor value and cursor permissions on copilot rejected;
  - `AgentCommandModule<{ tier: 'a' | 'b' }>` options;
  - custom-tag / no-command `JsonObject`;
  - a top-level `command` and a bare-function `agent.command` rejected;
  - `LumpAgentConfig` equal from `cli-types` and the `lumpcode` root.
- `presetVariables.types.test.ts`: a probe that the root, `cli-utils` and `cli-types` export the same `*AgentPermissions` / `*PresetOptions` / `PresetOptionsByTag`.
- Templates:
  - `scripts/repo-template.unit.test.mjs` (`describe('defineLump')`): `config.agent` equals `TEMPLATE_AGENT`, with no `command` and `lumpVariables` untouched; a caller agent wins.
  - `installPromptDryRun.unit.test.ts`: `agent: { command: 'cursor' }` with no model, and `lumpVariables` undefined.
- E2E: TS-S2, TS-S5, TS-S11, RUN-S3 and RUN-S7 inline sources use `agent: { command }`.

**Deleted, because they test removed code:**
- in `presetVariables.types.test.ts`: P4, P6, P9, P10, P11, T3, T5, T8, T9, the extraArgs describe, the lump halves of P1, P7, P8, T1, T6 and T7, and the `*PresetLumpVariables` JsonObject cases;
- the `LumpJsConfig.command takes a module or its command` case in `AgentCommandModule.types.test.ts`;
- the two `command: './agents/…'` cases in `fileReferences.unit.test.ts`.

**Live, green today and after impl:**
- Mechanical moves to `agent: { command }` where the command is never run: `validateLumpJsConfigFields`, `getJsConfigFromLumpName`, `defineConfig`, `lump-status`, `context-status`, `resume.unit.test.ts`, `resolveTargetLumpNames`, `workflowConfig`, and the `config.js` sources in `planLumpFromJsConfig` / `lump-plan`. Bare-function commands there became `agent: { command: { command: fn } }`.
- `MINIMAL_RUNNABLE_LUMP_CONFIG` is now `agent: { command: 'copilot' }`.
- New live cases:
  - D2 (the lump's tag or module wins);
  - "leaves agent out when no layer sets a command";
  - valid agent shapes and preset `lumpVariables` keys pass the load;
  - the removed-field check runs before the agent checks;
  - `createCliAgent` with an agent that has no `command` throws the existing no-default-command error;
  - the website template passes `lumpVariables` through and lets a caller `agent` win.
- `D10` now checks that the input's `agent` is not mutated.

**Results:**
- CLI: 1538 passed, 64 skipped, plus 1 failure, the `runWorkerSupervisor` crash-loop timing flake. It is untouched here and passed 13 of 13 when run alone.
- cli-utils: 56 passed, 2 skipped. Website `installPromptDryRun`: 7 passed, 1 skipped. `test:scripts`: 35 passed, 2 skipped.
- `npm run check-types` is clean.
- E2E was not run. Only skip marks and inline sources of skipped scenarios changed there, and both files parse.

### Gap

- **`createCliAgent` helper keeps a transitional line.** `openAgent` passes `agent` and also `defaultCommand: input.agent?.command`, marked `// agent-config: delete this line in the impl stage`. This keeps the 20 existing session tests live today. Impl deletes that one line besides unskipping.
- **`resolveAgentCallSettings` cast.** The test reads the function through a cast to `{ lump?, session?, call? }`. Impl may drop the cast, but it does not need to.
- **`typedVariables.types.test.ts` is unchanged.** It no longer has a `command` case since contexts-migrate. The module-as-`agent.command` type case lives in `LumpAgentConfig.types.test.ts` instead.
- **E2E harness not migrated.** `createE2eAgentCommandModule.ts` (`defaultE2eTsLumpConfig`, `defaultE2eLumpConfigTs`) still writes `command`, and most E2E scenarios use it, so moving it would break E2E today. `expect.yml` lists it for impl (goal 8). Until then, the five skipped scenarios have no live coverage.
- **Files beyond `expect-test.yml`:**
  - `runLumpFromLumpName/unit.test.ts` (W1);
  - `resolveTargetLumpNames`, `context-status`, `resume.unit.test.ts`;
  - `src/testing/runnableLumpConfigTs.ts` and its unit test.

  All of them set the lump's `command`, which fails the load after impl.
- **Line counts.** The new suites are larger than estimated:
  - `workflowAgentSessions` +148 (est. +55);
  - `planLumpFromJsConfig` +115 (+45);
  - `validateLumpJsConfigFields` +101 (+45);
  - `lump-plan` +81 (+45);
  - `createCliAgent` +109 (+55);
  - `LumpAgentConfig.types.test.ts` 143 (+70).

  `presetVariables.types.test.ts` is −291 / +93 against −180 / +15, which includes the probe helper. The rest are within a few lines.

### Adjustments

- **`lump-plan` and `plan.agent` details** decided here: the text line is the one right after `disabled:`, a module shows as `{ module: true }` with no `command`, and the key is absent when no layer sets anything.
- **`applyLumpConfigDefaults` with no command anywhere** leaves `agent` out (or keeps a lump agent with only `model`) rather than writing `agent: {}`.
- **The website template's first case** expects `lumpVariables` to be undefined when the caller gives none, because `config.lumpVariables` is passed through untouched (goal 8).
- **Stub tests need source files.** The new `setup` stub case first writes `src/foo.js` and `src/foo.ts`. With no source file to scan, `setup` waits on a prompt and the test hangs.
