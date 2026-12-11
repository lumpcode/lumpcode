# Requirements: Remove steps (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `remove-steps` · priority **19** · umbrella |
| **Order** | **`remove-steps`** → `agent-command-module` → `lean-api` → `lump-sessions` → `followup` |
| **Release** | 0.12.0 (breaking), together with `agent-command-module` and `lean-api`. No release in between: `dev` may hold the intermediate state |
| **Decided** | 2026-12-09/10, grilled; order and load rules revised after drafting the expects |
| **Packages** | `@lumpcode/core` (engine, types), `@lumpcode/recipes` (recipes and kit), `@lumpcode/cli` with `cli-types` / `cli-utils` (config load, `lump-plan`, scaffolds, transcripts), `packages/apps/website` (schema publication, `llms.txt`), docs and `.agents/memory` |

This file is the **canonical contract** for the tickets under `tickets/`. A ticket's own `requirements.md`, when it has one, says how it delivers its part; it does not restate these decisions.

## Problem statement and motivation

Lumpcode is a library first: `workflow` is its API. 0.11.0 deprecated steps with a warning. Core still runs a workflow as one hidden step (`workflowToSteps`, `isWorkflowStep` in `executeStepsForContextList`), so the engine, the events, the history and the types still carry step machinery that no supported lump uses.

1. Two execution paths in core (the step walk and the workflow) for one supported API.
2. Step vocabulary in public types a workflow author meets: `stepIndex` on events and history, `ExecuteStepsFailure*` returned by `runLump`, `stepWalkFailed` meaning "aborted".
3. JSON lump configs exist only for steps: JSON cannot hold a workflow function.
4. Ten `…Steps` recipes and kit helpers duplicate the workflow ones.

## Goals

1. Core runs one workflow per context; the step machinery is gone from every package.
2. No step vocabulary in the 0.12.0 public API, except the `StepVariables` name (lean-api retypes it).
3. A config that still sets `steps`, `prompt` or `registerCommands` gets a warning naming the replacement (the field is ignored); a JSON-only lump fails with a message naming the replacement.
4. One "Migrate to 0.12" page, whose steps section this umbrella writes.

## Non-goals

- Anything lean-api owns: `contextRunState`, `setupFn` / `teardownFn`, `contextListJson` (becomes `fromPathTemplate`), the FilePath form of fields, the `StepVariables` rename or retype, `push: false` per context (`workflowNotPushed` stays here).
- The agent command module shape (`AgentCommandModule`, its input without `stepVariables` / `contextRunState`, `resolvePresetChatSession`): backlog item `agent-command-module`. Here `CommandFn` only loses `stepIndex`.
- A replacement for `stepIndex` (a call id). See "Follow-up".
- A compatibility adapter. The 0.11.0 warning was the transition.
- The deprecated `workflow` alias of `stages` in backlog `desc.yml` (`parseFeatureWorkflow`): unrelated to steps, it stays.
- Project, local and daemon JSON configs (`projectConfig`, `localConfig`, `daemonConfig` schemas). They stay.

## User stories / use cases

1. As an author on 0.11 with a steps lump, I upgrade to 0.12.0 and `lump-plan` fails with `workflow is required.` plus a warning that steps were removed, linking the migration page, so I rewrite it as a workflow.
2. As an operator, a lump that kept a leftover `registerCommands` beside its `workflow` still runs on the worker, with a warning.
3. As an author with a `config.json` lump, the load fails with one message telling me to rewrite it as `config.ts`.
4. As a workflow author, my lump runs on 0.12.0 with no change (until the lean-api fields).
5. As a library user of `runLump`, I get `RunLumpFailureData` with `reason: 'aborted'` on an abort.

## Proposed behavior and UX

### Removed config surface (CLI)

Today an unknown field in a TypeScript lump config does not throw: nothing checks keys at runtime. The removed fields follow that rule. Each is **ignored with a warning**, in `run`, `lump-plan` and the daemon; the warnings stay in 0.12.0 and a later version drops them. `LumpJsConfig` no longer declares them, so TypeScript flags them in the editor.

| Input | Behavior | Message |
| --- | --- | --- |
| `steps` | Warning, ignored | `steps was removed in 0.12.0 and is ignored: write the lump's work as workflow. See https://www.lumpcode.com/docs/reference/migrate-0-12` |
| `prompt` | Warning, ignored | `prompt was removed in 0.12.0 and is ignored: call agent.prompt() inside workflow. See https://www.lumpcode.com/docs/reference/migrate-0-12` |
| `registerCommands` | Warning, ignored | `registerCommands was removed in 0.12.0 and is ignored: presets and command modules load on first use. Delete it.` |
| No `workflow` | Invalid config, as any invalid config today: `run` and `lump-plan` fail, the daemon skips the lump with the message | `workflow is required.` (the warnings above still print, so a 0.11 steps lump says why) |
| Lump folder with `config.json` and no `config.ts` / `config.js` | Invalid config, same handling | `JSON lump configs were removed in 0.12.0: rewrite config.json as config.ts. See https://www.lumpcode.com/docs/reference/migrate-0-12` |
| `config.json` beside `config.ts` / `config.js` | The TypeScript or JavaScript config wins, as today | none |
| `lump-create --config json` | Error naming the removal; `--config` accepts `ts` and `js` | |

One CLI util owns the field checks and their messages; config loading (`getJsConfigFromLumpName`, used by `run`, `lump-plan` and daemon discovery) calls it.

`setup` already offers only TypeScript and JavaScript; its "lump already has a config" check stops looking for `config.json`.

### `lump-plan`

`run` disappears from the text output (`run: workflow`) and from `--json` (`run: 'workflow' | 'steps'`). The `--prompts` flag is removed (Commander rejects it as unknown); the depth order becomes `--plan` > `--contexts` > validate only, and `promptsByContext` leaves `--json`. It only ever printed steps.

### `stepIndex` is removed, with no replacement

| Where | After |
| --- | --- |
| `CommandOutputEvent` `start` / `chunk` / `end` | No `stepIndex`. A call is identified by `contextName`, plus `callKind` and `label` on `start` |
| `HistoryEntry` | No `stepIndex`. `kind: 'prompt' \| 'shell' \| 'workflow'` is **required**; `label` describes the call |
| Transcript call header | `── <ctx> · prompt · <label> (<command>, session <id8>…) ──`, `── <ctx> · shell · <label> ──` (no index) |
| systemd scope unit | `lump-<lump>-<ctx>-<random>.scope` |
| `PresentOutputFn` input, `CommandFn` input | No `stepIndex` |

History files written by 0.11 keep their entries; nothing reads history back.

### Core types (`@lumpcode/core`)

| Before | After |
| --- | --- |
| `RunLumpInput.steps`, optional `workflow` | `workflow: WorkflowFn` required; `steps` gone |
| `ExecuteStepsFailureReason` | `RunLumpFailureReason = 'aborted' \| 'workflowThrew' \| 'workflowNotPushed' \| 'gitAddCommitFailed' \| 'workspaceTeardownFailed'` |
| `ExecuteStepsFailureData` | `RunLumpFailureData` (same fields: `message`, `reason?`, `contextResults?`) |
| `stepWalkFailed` (abort, timeout) | `aborted` |
| `Step`, `Steps`, `PromptFn`, `PromptFnInput`, `PromptFnOutput`, `PostCommandExecFn` | Removed |
| `HistoryEntry.stepIndex`, `kind?` | No `stepIndex`; `kind` required |
| `CommandFn` input `stepIndex` | Removed. `stepVariables`, `contextRunState`, `sessionId?` stay until `agent-command-module` / lean-api |
| `StepVariables` | Keeps its name |

Internal: `executeStepsForContextList` becomes `runContextList`; `collectStepsForContext`, `workflowToSteps`, `isWorkflowStep`, `continueOnError` and the `postCommandExecFn` path are deleted.

### Recipes (`@lumpcode/recipes`)

Removed: `featureBacklogSteps`, `backlogSteps` (and its alias `backlogRecipe`), `abstractionFinderSteps`, `abstractionBacklogSteps`, `retryUntilGreenSteps`, `getValidationLoopSteps`, `getRecursiveSteps`, `requireArtifactStep`, `setTaskDoneStep`, `folderSetTaskDoneStep`, `shellCommand`, `resolveImplValidateCommand`, and their option types (`FeatureBacklogStepsOptions`, `FeatureBacklogStepsPromptFns`, `ValidationCommandFn`, `BacklogStepsOptions` and the other steps-only types). The workflow recipes keep their names, options and behavior.

## Technical approach

Every ticket lands on `dev` before 0.12.0 is cut. Each ticket's PRs keep `npm run check-types` and the tests green, which sets the order: **every consumer is cleaned before the API it consumes is removed**, so no ticket needs a bridge. Every ticket runs the `impl` stage only (`stages: [impl]`): removals have no tests to write first, the existing tests and each ticket's `expect.yml` are the safety net, and the few new behaviors (warnings, load errors) get their tests in `impl`. Core goes last, in two tickets: the CLI (config resolution, `lump-plan`, its tests and the E2E harness) consumes core's steps.

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `test-fixtures` | 19 | — | Prefactor on today's tree, no behavior change: the shared CLI test fixtures (`writeLumpConfigJson`, `multiBranchFixtures`, the `lump-status` / `context-status` fixtures), the E2E harness (`createE2eProject`, `createE2eAgentCommandModule`, `createE2eLoopMock`, which uses `getValidationLoopSteps`) and every test lump written as `config.json` with `prompt` / steps become `config.ts` workflow lumps |
| `recipes` | 20 | `test-fixtures` | The step recipes and helpers removed; `setTaskDone` absorbs `folderSetTaskDoneStep`; `featureBacklog`'s default prompts typed `(input: FeatureBacklogPromptInput<V>) => string`; `.lumpcode/helpers/learningsPrompts.ts` drops its `PromptFn` wrapper |
| `cli` | 21 | `recipes` | The removed fields warned and ignored, `workflow is required.`; the CLI stops building `steps` for `runLump` and stops calling `collectStepsForContext`; `run`, `--prompts` and `promptsByContext` gone from `lump-plan`; `normalizeSteps`, `resolveSteps`, `preRegisterCommands` and the command-setup path only steps used, the steps transcript header, the 0.11 deprecation warning, `LumpJsConfigSteps` and the steps re-exports of `cli-types` / `cli-utils` removed. JSON code stays for `json-configs` |
| `json-configs` | 22 | `cli` | JSON lump configs removed (loader, `jsonConfigToJsConfig`, `validateLumpJsonConfig`, `LumpJsonConfig`, `LumpJsonConfigStep`, `lumpConfig.schema.json`, its website entry in `nuxt.config.ts`, its `llms.txt` line, its path in `.github/workflows/deploy-website.yml`), the load error, `lump-create --config`, `setup`'s existence check |
| `core-workflow-only` | 23 | `json-configs` | Last code tickets, with no consumer left: one workflow per context, `runContextList`, the step walk and step types deleted (`Step`, `Steps`, `PromptFn`, `PostCommandExecFn`, `collectStepsForContext`, `workflowToSteps`) |
| `core-renames` | 24 | `core-workflow-only` | `stepIndex` removed with its CLI consumers (transcripts, `PresentOutputFn`), `aborted`, `RunLumpFailure*` |
| `docs` | 25 | `core-renames` | Docs, website nav, package READMEs, memory, the `lumpcode` skill, and the steps section of "Migrate to 0.12" |

The steps deprecation warning (0.11) and its helpers are removed with the code they warn about.

## Testing strategy

| Level | Covers |
| --- | --- |
| Existing workflow unit and integration tests (`runLump/workflow.unit.test.ts`, `createWorkflowRuntime`, timeout, abort, teardown) | The safety net. They pass unchanged except assertions on step internals, `stepIndex`, and `stepWalkFailed` (now `aborted`) |
| Step-walk tests (`executeStepsForContextList` steps cases, `collectStepsForContext`, `workflowToSteps`, steps recipes, `normalizeSteps`) | Deleted with the code |
| CLI tests that ran `config.json` / `prompt` / steps lumps | Moved to `config.ts` workflow lumps by `test-fixtures`, before anything is removed |
| CLI config loading | One test per removed input: `steps`, `prompt`, `registerCommands` beside a `workflow` warn and the lump loads; no `workflow` fails; JSON-only folder fails; JSON beside TS loads the TS |
| `lump-plan` | No `run` or `promptsByContext`; `--prompts` rejected; warnings and errors reported |
| `lump-create` / `setup` | `--config json` fails; `setup` ignores `config.json` in its existence check |
| Transcripts and systemd unit name | Headers and unit names without an index |
| E2E (`npm run test:e2e:ci`) | Packed CLI runs a workflow lump; the E2E loop mock drops `stepIndex` |
| This repo | Every lump in `.lumpcode/` passes `lump-plan` unchanged (none uses steps) |

## Docs updates

| Document | Change |
| --- | --- |
| `packages/apps/cli/DOCS/reference/migrate-0-12.md` (new) | Steps section: a steps lump as a workflow, each removed `…Steps` recipe and kit helper and its workflow replacement, a JSON config as `config.ts`, `registerCommands` removed. lean-api and `agent-command-module` add their sections later |
| `DOCS/config/lump.md`, `DOCS/config/advanced.md`, `DOCS/reference/commands.md` (`--prompts`), `DOCS/start/observe.md` (transcript headers), author guides (`DOCS/author/steps.md` deleted), `DOCS/reference/migrate-0-11.md` links | Remove "Advanced: steps", "Experimental: JSON configs", `steps` / `prompt` / `registerCommands` fields, the `$schema` example |
| Package READMEs (core, recipes, cli-types, cli-utils), website docs nav (`app/utils/docsNav.ts`: Steps entry out, "Migrate to 0.12" in, old URLs redirected) | No steps, no JSON lump configs |
| `.agents/skills/lumpcode` | No steps shapes |
| `.agents/memory` | Remove the steps ontology note and step-only concepts in domain notes; `writing/docs.md` no longer names `lumpConfig.schema.json` |
| Root `AGENTS.md` | The TypeScript-first and steps lines of "Learned User Preferences" say JSON lump configs and steps were removed in 0.12.0 |

## Acceptance criteria

1. `runLump` with no `workflow` fails; core has no step walk and exports no `Step`, `Steps`, `PromptFn`, `PostCommandExecFn` or `ExecuteSteps*` type.
2. No `stepIndex` in core, cli, recipes or dashboard source.
3. An abort returns `reason: 'aborted'` in `RunLumpFailureData`.
4. Each removed field warns and is ignored in `run`, `lump-plan` and the daemon; a lump with no `workflow` or a JSON-only lump fails `run` / `lump-plan` and is skipped by the daemon, with the messages above.
5. `lump-plan` output has no `run` or `promptsByContext`, and `--prompts` is not an option.
6. `lumpcode.com/schemas/lumpConfig.schema.json` is no longer published; the other schemas are.
7. `@lumpcode/recipes` exports no `…Steps` / `…Step` symbol, `shellCommand` or `resolveImplValidateCommand`; the workflow recipes' tests pass unchanged.
8. `npm run check-types`, the package tests and `npm run test:e2e:ci` pass; every repo lump passes `lump-plan`.
9. "Migrate to 0.12" exists with the steps section, and no doc mentions steps or JSON lump configs outside it.

## Follow-up (not scheduled)

Transcripts attribute output by "current call": calls run in parallel inside one workflow (`Promise.all([shell('lint'), shell('test')])`) interleave and are attributed to the last started call. With `stepIndex` gone there is no call id; a fix would add one to the events and key presenters by it. Transcript display only; to be designed later.
