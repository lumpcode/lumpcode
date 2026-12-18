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

## impl stage

### Expected

`requirements.md` goals 1 to 8 and `expect.yml`. In short:

- `LumpJsConfig.agent: LumpAgentConfig` with `options` typed by the command.
- The preset option types move to `cli-types`.
- `resolveAgentCallSettings` takes `lump`, and `createCliAgent` takes `agent`.
- `applyLumpConfigDefaults` fills `agent.command`.
- New load checks: `command` in `REMOVED_IN_0_12`, `AGENT_COMMAND_FILE_PATH`, `invalidAgentMessage`.
- `lump-plan` shows the resolved agent.
- The `*PresetLumpVariables` types are deleted.
- The template, lumps, scaffolds, E2E harness and install prompt move to `agent`.

The stage also unskips every test the testImpl stage skipped and deletes the transitional `defaultCommand` line in the `createCliAgent` test helper.

### Landed

The marker commit for this stage does not exist yet. These are working-tree changes.

**Types:**
- New `src/types/PresetOptions.ts` holds the six `<Preset>AgentPermissions` / `<Preset>PresetOptions` types and `PresetOptionsByTag`.
- New `src/types/LumpAgentConfig.ts` holds `LumpAgentConfig<C>`, `LumpAgentCommand` (a tag or `AgentCommandModule<any>`) and `LumpAgentOptions<C>`. `LumpAgentOptions<C>` uses a non-distributive conditional:
  - an imported module gives `Partial<O>`;
  - a built-in tag gives its preset's options;
  - any other tag, or the wide default, gives `JsonObject`.
- `LumpJsConfig` gains a fourth generic `C` and `agent?: LumpAgentConfig<C>`, and its `command` field is gone.
- Both `defineConfig`s infer `C`.
- `OutputDetailVariables` is deleted.
- `types/index.ts` and `cli-types/src/types.ts` export the new types.
- In `cli-utils`, the seven preset files are deleted. `presets/index.ts` re-exports the option types from `@lumpcode/cli-types`, and `index.ts` drops the `*PresetLumpVariables` and `PresetExtraArgsVariables` names.

**Load and layering:**
- `validateLumpJsConfigFields`:
  - `{ field: 'command', replacement: 'agent: { command }' }` is the last entry of `REMOVED_IN_0_12`;
  - `AGENT_COMMAND_FILE_PATH` and `invalidAgentMessage` are exported;
  - the agent shape check runs right after the removed-field check.
- `applyLumpConfigDefaults` drops `command` from `LUMP_DEFAULT_KEYS` and fills `agent.command` from the resolved command.
- `resolveAgentCallSettings` takes `lump?` instead of `lumpVariables`, and `lumpLevel()` is deleted.
- `createCliAgent` takes `agent?`: `agent.command` is the default command, and the rest is the lump layer for prompts and for `createSession`.
- `jsConfigToRunLumpInput`:
  - destructures `agent`, preloads a tag and passes `agent` on;
  - `loadWorkflowCommandModule` throws `AGENT_COMMAND_FILE_PATH` for a file ref;
  - `loadCommandModule` drops `importBasePath`, along with the `lumpImportBasePath` and `pathExists` imports.
- Comments and messages:
  - the comment in `resolveOutputDetail.ts`;
  - the message of the `projectLocalConfigSchema` tag check;
  - the `command` description in both schema JSON files.

**lump-plan:**
- `planLumpFromJsConfig` adds `PlanLumpAgent` and `PlanLumpOutput.agent` (set after `disabled`, through `planAgent()`).
- `formatHumanPlan` prints `agent: <tag | imported module>[ (model m)]`. A lump agent with no command anywhere prints `no default command`.

**Scaffolds and E2E:**
- The `setup` `contextsStubSource` and the `lump-create` `workflowStubSource` write `agent: { command }`.
- `createE2eAgentCommandModule.ts` writes `agent: { command }` in both helpers.

**Website:** `install-prompt.md` changes:
- the template merges `agent: { command: COMMAND, model when set, ...config.agent }` and passes `lumpVariables` through untouched;
- the prose line is updated;
- step 6 says "Remove the stub `agent`".

**This repo:**
- `.lumpcode/templates/main.ts` uses `TEMPLATE_AGENT`. When the resulting command is claude-code, `agent` is `{ ...TEMPLATE_AGENT, ...config.agent }`. Otherwise it is `{ ...config.agent, command }`.
- `autoTriage`, `bugHunter`, `polisher`, `trimmer`, `writer` and `presetSmoke` move `lumpVariables.model` to `agent.model`.

**Tests:**
- All skipped tests are unskipped: 18 files, including the five E2E scenarios.
- The `defaultCommand` line in the `createCliAgent` test helper is deleted.

**Results:**
- `npm run check-types` is clean, `.lumpcode` included.
- CLI: 1602 of 1603 passed. The one failure is the known `runWorkerSupervisor` crash-loop timing flake, which passed 13 of 13 when run alone.
- cli-utils: 58 passed. `test:scripts`: 37 passed. Website `installPromptDryRun`: 8 passed.
- `npm run test:e2e:ci`: 73 passed, 1 skipped. The skip is `repo-self-worker`, which is opt-in.
- A `grep` finds no read of `lumpVariables.model`, `.extraArgs`, `.agentPermissions` or `.outputDetail` outside tests and the backlog.

### Gap

- **Files beyond `expect.yml`:**
  - Four `.lumpcode` lumps typed `V` as `CursorPresetLumpVariables`: `backlog`, `bugfixes`, `docs` and `qol`. Three that `expect.yml` lists for the model move (`autoTriage`, `bugHunter`) also needed this. All now use `LumpVariables`; without the change `check-types` fails.
  - `packages/apps/website/public/schemas/*.schema.json` got the same description edit. They are gitignored copies, so the change does not show in the diff.
- **Test edits beyond unskipping.** These tests set the lump's `command` or expected the old stub, and the testImpl stage had not moved them. The edits are mechanical moves to `agent`:
  - `src/testing/tsLumpFixtures.ts`: the P1 / P3 fixtures use `agent: { command: { command: fn } }`.
  - `jsConfigToRunLumpInput/tsHooks.unit.test.ts` J5 uses `agent: { command: 'test-agent' }`.
  - `setup/testing/general.unit.test.ts`: four `toContain('command: "<tag>",')` assertions now expect `agent: { command: "<tag>" },`.
  - The `lump-plan` describe `the resolved agent (agent-config)` is nested in the F\* block, which writes no `local.json` and no `my-lump` folder. It gains a `beforeEach` that writes a dedicated `local.json` (the shared case overwrites it), and `writeLump` creates the lump folder.
- **Line counts.** Most files are within a few lines of the estimates. The differences:
  - `validateLumpJsConfigFields` +37 (est. +35);
  - `planLumpFromJsConfig` +27 (+22);
  - `jsConfigToRunLumpInput` −39 / +12 (−22 / +12): the `importBasePath` plumbing went too;
  - `resolveAgentCallSettings` −19 / +6 (−16 / +5);
  - `LumpAgentConfig.ts` +26 (+35);
  - `.lumpcode/templates/main.ts` −14 / +9 (−18 / +12).
- **Docs still name the removed types.** `DOCS/author/agents.md`, its website copy and the `cli-utils` README still name `<Preset>PresetLumpVariables` and `lumpVariables` for the model. They are out of scope here and left to the `docs` ticket.

### Adjustments

- **A lump agent with no command** prints `agent: no default command[ (model m)]` in `lump-plan` text. The requirements only define the tag and module forms.
- **The resolveAgentCallSettings cast stays.** The test still reads the function through its cast; it works unchanged.

## Review

### Problems found

- **The template dropped its permissions when a lump set any `agent.options` key.** `.lumpcode/templates/main.ts` merged `{ ...TEMPLATE_AGENT, ...config.agent }`, so a claude-code lump with `agent: { options: { outputDetail: 'quiet' } }` lost `permissions: { permissionMode: 'bypassPermissions' }`. The agent was back on `acceptEdits` and could not build or test. Before this change, `lumpVariables.outputDetail` and `agentPermissions` were separate keys, so this did not happen. Cause: ambiguous spec. Goal 8 writes the shallow spread, but `resolveAgentCallSettings` layers `options` per top-level key everywhere else. Fix: the template also merges `options: { ...TEMPLATE_AGENT.options, ...config.agent?.options }`, still only when the resulting command is claude-code. A lump that sets its own `permissions` still replaces the template's. Test: two new assertions in `scripts/repo-template.unit.test.mjs` (`lets a caller replace the agent…`), which failed before the fix.

### Checked and sound

- Crash, kill -9, timeout, signal: the change only touches config load, layering and display. It writes no state, takes no lock and does not push, so no interleaving changes. Dedicated `lump-plan` sends `agent` as JSON from the discovery child (`planAgent` copies `options` and `extraArgs`, and a module shows as `module: true`, never the object itself).
- Every load path validates before defaults: `discoverBranch`, `runExecutor`, `run`, `lump-status`, `runLumpFromLumpName` and `planLumpFromJsConfig` all go through `getJsConfigFromLumpName` → `validateLumpJsConfigFields`, then `applyLumpConfigDefaults`. So a bad `agent` never reaches the `{ ...result.agent }` spread.
- No code outside the change reads a lump's top-level `command` or the four preset `lumpVariables` keys. A grep over `packages`, `scripts`, `.lumpcode/templates` and `.lumpcode/lumps` finds none. Recipes and their starter files set neither.
- File refs are rejected in both places: at load (`agentFieldError`), and at run time for `agent.session('./x.js')` (`loadWorkflowCommandModule` throws `AGENT_COMMAND_FILE_PATH` before any import). The `importBasePath` plumbing is gone with no caller left.
- A module `agent.command` is checked for lifecycle exports at load (`jsConfigToRunLumpInput`), as a tag is preloaded.
- Guard: `lumpVariables` still reach `createSession` and the module as data only. `resolveAgentCallSettings` gets just `lump` / `session` / `call`, and tests cover `model`, `extraArgs`, `agentPermissions` and `outputDetail` set alone.
- Layering is lump > local > project for `agent.command` (`resolved.command` is already local over project). The lump's `model` / `extraArgs` / `options` are kept, and the input is not mutated (D10).
- Typing: `C` is inferred from `agent.command`. With no `command`, it falls back to `JsonObject` options. The `defineConfig` result widens `C` back, which is still assignable, so templates typed `LumpJsConfig<V, RV, CV>` keep working (`check-types` is clean, `.lumpcode` included).
- The template still always sets `agent.command`, so project / local `command` never applies to this repo's lumps, same as before (the template used to inject `command`).
- Out of scope and left alone: the docs and the `cli-utils` README still name `*PresetLumpVariables` (the `docs` ticket).
- Not fixed (only possible against the types): `options` is checked as a plain object, not as JSON. A JS lump passing a function inside `options` would make `planAgent`'s `structuredClone` throw in `lump-plan`, where the load check would have given a clean message. `AgentCommandModule<O extends JsonObject>` rules it out at the type level.
