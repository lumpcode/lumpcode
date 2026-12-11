# Migrate to 0.12

0.12.0 is a breaking release. A lump's work is one [workflow](../author/workflows.md): steps, the `prompt` field and JSON lump configs are gone. A lump that already uses `workflow` in `config.ts` or `config.js` runs with no change.

## Steps become a workflow

`steps`, `prompt` and `registerCommands` are no longer part of the lump config. When a config still sets one, `run`, `lump-plan` and the worker print a warning and ignore the field:

```text
steps was removed in 0.12.0 and is ignored: write the lump's work as workflow. See https://www.lumpcode.com/docs/reference/migrate-0-12
prompt was removed in 0.12.0 and is ignored: call agent.prompt() inside workflow. See https://www.lumpcode.com/docs/reference/migrate-0-12
registerCommands was removed in 0.12.0 and is ignored: presets and command modules load on first use. Delete it.
```

A lump without a `workflow` is invalid and fails with `workflow is required.`: `run` and `lump-plan` stop, and the worker skips the lump. A 0.11 steps lump therefore prints the warning above, then that error. Rewrite it:

```ts .lumpcode/lumps/vuePort/config.ts (0.11)
import { defineConfig } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { COMPONENT: 'src/components/{NAME}/index.tsx' },
  steps: [
    'Read @{COMPONENT} and write a short plan to {NAME}-plan.md. No source changes.',
    'Following {NAME}-plan.md, port @{COMPONENT} to Vue 3.',
  ],
})
```

```ts .lumpcode/lumps/vuePort/config.ts (0.12)
import { defineConfig } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { COMPONENT: 'src/components/{NAME}/index.tsx' },
  async workflow({ context, agent }) {
    const { COMPONENT } = context.variables
    await agent.prompt(`Read @${COMPONENT} and write a short plan to ${context.name}-plan.md. No source changes.`)
    await agent.prompt(`Following ${context.name}-plan.md, port @${COMPONENT} to Vue 3.`)
  },
})
```

Each piece of a steps lump has a plain counterpart:

| 0.11 | 0.12 workflow |
| --- | --- |
| `prompt: '…'` or a string step | `await agent.prompt('…')` |
| `promptTemplate` with `{VAR}` / `@{VAR}` | A template string with `${context.variables.VAR}`. Nothing is substituted for you. |
| `promptTemplate: 'port.md'` (a prompt file) | Read the file yourself (`readFile` from `node:fs/promises`) and build the string. |
| `promptFn` | Build the string in the workflow. |
| A step with `commandFn` (build, tests) | `await shell('npm test')`, or `shell({ executable, args })` |
| A step with another `command` | `const other = await agent.session('claude-code')`, then `other.prompt(…)` |
| `stepVariables` (`model`, …) on a step | Options on the session or the call: `agent.session({ model })`, `session.prompt(text, { model })` |
| `newChat` / `chatIdIndex` | `agent.session()` opens a new chat; `agent.session({ sessionId })` returns to one |
| `timeoutMillis` on a step | `timeoutMillis` on the prompt or `shell` call. The lump's `timeoutMillis` now limits the whole workflow (2 hours by default). |
| `continueOnError` | Calls never throw: check `succeeded` and decide. `mustSucceed` throws when you want the context to stop. |
| `postCommandExecFn` reading the output | Read `output` from the returned result. |
| A function in `steps` that returns more steps | An `if` or a loop. |
| `contextRunState` shared between steps | A local variable in the workflow. |
| `registerCommands` | Delete it. A preset or command module loads the first time the workflow uses it. |

A failing step used to stop the context. In a workflow, return `{ push: false }` (or throw) to hold the branch back, and `{ succeeded: false }` to push it marked as failing. See [Decide what happens to the branch](../author/workflows.md#decide-what-happens-to-the-branch).

## Steps recipes and kit

The `…Steps` recipes and the steps kit are removed from `lumpcode` and `@lumpcode/recipes`. There are no aliases.

| Removed | Use instead |
| --- | --- |
| `featureBacklogSteps` | `featureBacklog`. `promptFns` becomes `prompts`; `desc.yml` uses `stages` ([Migrate to 0.11](migrate-0-11.md#featurebacklog-promptfns-becomes-prompts)). |
| `backlogSteps`, its alias `backlogRecipe` | `backlog`. `stages.<name>.steps` becomes `stages.<name>.workflow`. |
| `abstractionFinderSteps` | `abstractionFinder`. `steps` becomes `workflow`. |
| `abstractionBacklogSteps` | `abstractionBacklog`. `implSteps` becomes `workflow`. |
| `retryUntilGreenSteps`, `getValidationLoopSteps`, `getRecursiveSteps` | `retryUntilGreen({ session, shell, prompt, check })` inside a workflow. `fixSteps` becomes `fixPrompt`, `maxIterations` becomes `maxAttempts`. It returns `{ succeeded }` instead of setting `__VALIDATION_FAILED__`. |
| `requireArtifactStep` | `requireArtifact({ session, workspacePath, path, prompt })`, which prompts until the file exists. |
| `setTaskDoneStep`, `folderSetTaskDoneStep` | `await setTaskDone({ workspacePath, context })` |
| `shellCommand(script)` | `await shell(script)`. A `{ executable, args }` command no longer needs a helper. |
| `resolveImplValidateCommand` | Pass `implValidateCommand` to the recipe as a string, `{ executable, args }`, or `({ context, lumpVariables }) => …`. |

The step-only option types (`FeatureBacklogStepsOptions`, `FeatureBacklogStepsPromptFns`, `ValidationCommandFn`, `BacklogStepsOptions`, …), `defineStep` and `StepFn` are removed with them. The `featureBacklog` default prompts (`defaultImplPrompt`, …) take `{ context, lumpVariables }`; drop the `stepIndex` and `contextRunState` you passed in 0.11.

## JSON configs become `config.ts`

A JSON file cannot hold a workflow, so JSON lump configs are removed. A lump folder with a `config.json` and no `config.ts` or `config.js` fails to load:

```text
JSON lump configs were removed in 0.12.0: rewrite config.json as config.ts. See https://www.lumpcode.com/docs/reference/migrate-0-12
```

Move the fields into `defineConfig` and write the `prompt` or `steps` as a workflow, as above:

```ts .lumpcode/lumps/vuePort/config.ts
import { defineConfig } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { COMPONENT: 'src/components/{NAME}/index.tsx' },
  async workflow({ context, agent }) {
    await agent.prompt(`Port @${context.variables.COMPONENT} to Vue 3.`)
  },
})
```

Then delete `config.json`. A `config.json` left beside a `config.ts` or `config.js` is ignored. `lumpcode lump-create --config` accepts `ts` (the default) or `js`. `https://lumpcode.com/schemas/lumpConfig.schema.json` is no longer published; drop the `$schema` line with the file. The project, local and daemon JSON files are unchanged.

## `lump-plan`

- `--prompts` is removed. A workflow builds its prompts while it runs. Use `--contexts` or `--plan`.
- The `run: workflow` line and the `run` and `promptsByContext` fields of `--json` are gone.

## Events, history and transcripts

- `stepIndex` is gone from command output events, `keepHistory` entries, the `CommandFn` input and `PresentOutputFn`. A history entry always has `kind` (`prompt`, `shell` or `workflow`) and a `label`. History files written by 0.11 keep their entries.
- Transcript headers drop the call number: `── UserCard · prompt · <label> (cursor, session 3f9c2a1b…) ──`.

## `@lumpcode/core`

- `runLump` requires `workflow`. `steps`, `Step`, `Steps`, `PromptFn`, `PostCommandExecFn` and `ExecuteSteps*` are removed.
- `ExecuteStepsFailureData` is `RunLumpFailureData` and `ExecuteStepsFailureReason` is `RunLumpFailureReason`. The abort and timeout reason `stepWalkFailed` is `aborted`.
