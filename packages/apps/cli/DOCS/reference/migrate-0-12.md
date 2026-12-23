# Migrate to 0.12

0.12.0 is a breaking release. A lump's work is one [workflow](../author/workflows.md): steps, the `prompt` field and JSON lump configs are gone, and the lump config keeps `contexts`, `workflow`, `lumpVariables` and `agent` around the scheduling fields: see [The lean lump config](#the-lean-lump-config). On a worker, daemons are replaced by committed groups: see [Daemons become groups](#daemons-become-groups).

Each section below is one change, with its before and after. To migrate a repo in one pass, give this prompt to your coding agent:

```text prompt
Migrate this repo's Lumpcode setup to 0.12. Follow https://www.lumpcode.com/docs/reference/migrate-0-12.md: read the whole page first, then apply each section that matches something in this repo.

Look through .lumpcode/ (lumps, templates, commands, daemons) and project.json, and convert:
1. A lump config with steps, prompt or registerCommands: write its work as one workflow ("Steps become a workflow"). Keep the agent calls, their order, their models and their sessions.
2. A lump with only config.json: rewrite it as config.ts ("JSON configs become config.ts").
3. A custom command module: type it AgentCommandModule and use the 0.12 input ("Command modules become AgentCommandModule"); move permissions to options.permissions.
4. A template or lump that copies .env files or installs dependencies in postSetupWorkspaceFn: move that to envFiles and refreshCommand in .lumpcode/project.json, with npm install, not npm ci ("Preparation moves from templates to project.json"). Move what the workflow alone needs into prepare() in config.ts.
5. Every lump and template field removed by "The lean lump config": convert each one as its subsection says (contexts, agent, workflow code, createSession, prepare, finish, imports, push: false), and write contexts before workflow.
6. Daemon files in .lumpcode/daemons/: convert them to groups as the "Convert daemon files" section and its prompt say, time zones included.
7. A lump, template, project.json or local.json whose command is 'cursor': switch it to 'grok' ("The cursor preset becomes grok"), unless .lumpcode/commands/cursor.ts or .js exists. Replace options.permissions.cursorConfigDir with Grok's sandbox, allowedTools and disallowedTools, and name the old config folder in your summary.

Then run `lumpcode lump-plan <lumpName>` for every lump and fix what fails to load.

Do not commit, push, or open a pull request. Show me the diff and a summary: what you converted, and every value you dropped.
```

## Steps become a workflow

`steps`, `prompt` and `registerCommands` are no longer part of the lump config. When a config still sets one, the load fails: `run` and `lump-plan` stop, and the worker skips the lump. One line names every removed field found, with its replacement:

```text
Lump fields removed in 0.12.0: steps (write the lump's work as workflow), prompt (call agent.prompt() inside workflow), registerCommands (delete it: presets and command modules load on first use). See https://www.lumpcode.com/docs/reference/migrate-0-12
```

A lump without a `workflow` is invalid too and fails with `workflow is required.`. Rewrite it:

```ts .lumpcode/lumps/vuePort/config.ts (0.11)
import { defineConfig } from 'lumpcode'

export default defineConfig({
  command: 'claude-code',
  contextListJson: { COMPONENT: 'src/components/{NAME}/index.tsx' },
  steps: [
    'Read @{COMPONENT} and write a short plan to {NAME}-plan.md. No source changes.',
    'Following {NAME}-plan.md, port @{COMPONENT} to Vue 3.',
  ],
})
```

```ts .lumpcode/lumps/vuePort/config.ts (0.12)
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ COMPONENT: 'src/components/{NAME}/index.tsx' }),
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
| `newChat` / `chatIdIndex` | `agent.session()` opens a new chat; `agent.session({ name })` returns to one ([Sessions](../author/workflows.md#sessions)) |
| `timeoutMillis` on a step | `timeoutMillis` on the prompt or `shell` call. The lump's `timeoutMillis` now limits the whole workflow (2 hours by default). |
| `continueOnError` | Calls never throw: check `succeeded` and decide. `mustSucceed` throws when you want the context to stop. |
| `postCommandExecFn` reading the output | Read `output` from the returned result. |
| A function in `steps` that returns more steps | An `if` or a loop. |
| `contextRunState` shared between steps | A local variable in the workflow. |
| `registerCommands` | Delete it. A preset or command module loads the first time the workflow uses it. |

A failing step used to stop the context. In a workflow, return `{ push: false }` to hold the context back (throw to stop the branch), and `{ succeeded: false }` to push it marked as failing. See [Decide what happens to the branch](../author/workflows.md#decide-what-happens-to-the-branch).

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
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ COMPONENT: 'src/components/{NAME}/index.tsx' }),
  async workflow({ context, agent }) {
    await agent.prompt(`Port @${context.variables.COMPONENT} to Vue 3.`)
  },
})
```

Then delete `config.json`. A `config.json` left beside a `config.ts` or `config.js` is ignored. `lumpcode lump-create --config` accepts `ts` (the default) or `js`. `https://lumpcode.com/schemas/lumpConfig.schema.json` is no longer published; drop the `$schema` line with the file. `project.json` and `local.json` stay JSON; daemon files become [groups](#daemons-become-groups).

## Command modules become `AgentCommandModule`

A custom command module (`.lumpcode/commands/<name>.ts`, a lump-relative file, or an inline `command`) is typed `AgentCommandModule<Options>`, and its `command` `AgentCommandFn<Options>`. `CommandFn` and `CommandModule` are removed, with no alias. The input changes:

| 0.11 input | 0.12 input |
| --- | --- |
| `sessionId?` | `sessionId`, always given. Drop any fallback that built a chat id. |
| `stepVariables.model ?? lumpVariables.model` | `model`, already layered (call, session, lump) |
| `stepVariables.extraArgs ?? lumpVariables.extraArgs` | `extraArgs`, layered the same way |
| `stepVariables.permissions`, `lumpVariables.agentPermissions` | `options.permissions`, or any key of your `Options` |
| `contextRunState` | Removed. Pass what the agent needs through `options`. |
| `context`, `prompt`, `lumpVariables`, `projectRoot`, `workspacePath` | Unchanged |

```ts .lumpcode/commands/my-agent.ts (0.11)
import { defineCommand } from 'lumpcode'

export const command = defineCommand(({ prompt, sessionId, stepVariables, lumpVariables }) => ({
  executable: 'my-agent',
  args: ['--chat', sessionId ?? 'new', '--model', String(stepVariables?.model ?? lumpVariables.model), '--message', prompt],
}))
```

```ts .lumpcode/commands/my-agent.ts (0.12)
import { defineCommand } from 'lumpcode'

export const command = defineCommand<{ approval?: 'ask' | 'never' }>(({ prompt, sessionId, model = 'default', options }) => ({
  executable: 'my-agent',
  args: ['--chat', sessionId, '--model', model, ...(options.approval ? ['--approval', options.approval] : []), '--message', prompt],
}))
```

`defineCommand<Options>` and `defineCommandModule<Options>` take the module's options type instead of `<V, SV>`. `setup` and `teardown` exports are removed: [The lean lump config](#a-command-modules-setup-and-teardown-become-createsession). See [Custom command module](../author/agents.md#custom-command-module).

## `permissions` becomes `options.permissions`

`permissions` is no longer a session or call option. Settings the agent understands go in `options`, and a preset reads its permissions from `options.permissions`:

```ts config.ts (0.11)
const session = await agent.session({ permissions: { permissionMode: 'plan' } })
await session.prompt('Plan the change.', { permissions: { permissionMode: 'plan' } })
```

```ts config.ts (0.12)
const session = await agent.session({ options: { permissions: { permissionMode: 'plan' } } })
await session.prompt('Plan the change.', { options: { permissions: { permissionMode: 'plan' } } })
```

`options` layers per top-level key: a call that sets only `outputDetail` keeps the session's `permissions`. The lump level is `agent.options` ([`agent`](#command-and-the-agent-keys-of-lumpvariables-become-agent)). `agent.prompt()` is typed from `agent.command`; for a session with another tag, write `agent.session<ClaudeCodePresetOptions>('claude-code', …)`. See [Talk to the agent](../author/workflows.md#talk-to-the-agent).

## The cursor preset becomes `grok`

The Cursor CLI became Grok Build, and 0.12.0 removes the `cursor` preset; use the `grok` preset, which runs the `grok` binary. A lump whose `agent.command` is still `'cursor'` fails at load:

```text
The cursor preset was removed in 0.12.0: use command: 'grok' instead. See https://www.lumpcode.com/docs/reference/migrate-0-12
```

```ts config.ts (0.11)
agent: { command: 'cursor', options: { permissions: { cursorConfigDir: '/home/worker/.cursor-unattended' } } },
```

```ts config.ts (0.12)
agent: {
  command: 'grok',
  options: { permissions: { disallowedTools: ['Bash(git commit:*)', 'Bash(git push:*)'] } },
},
```

- The same applies to `command` in `project.json` and `local.json`.
- A command module of your own named `cursor` (`.lumpcode/commands/cursor.ts` or `~/.lumpcode/commands/cursor.js`) keeps loading under that name.
- `cursorConfigDir` is gone, with no Grok equivalent. Set Grok's rules with `options.permissions` (`sandbox`, `allowedTools`, `disallowedTools`, see [Agents](../author/agents.md#model-and-permissions)) or in `~/.grok/config.toml`.
- `grok` sends no `--model` unless you set `model`.

## `StepVariables` type arguments are removed

`StepVariables` is gone from every type. The second type argument of `defineConfig`, `WorkflowFn`, `WorkflowResult`, `ContextResult`, `HistoryEntry`, `RunLumpInput` and the recipes now types the workflow result's `variables`, and must be a JSON object:

| 0.11 | 0.12 |
| --- | --- |
| `defineConfig<V, SV>` | `defineConfig<V, RV>`, `RV extends JsonObject`: the type of the returned `variables` |
| `ClaudeCodePresetStepVariables` (any `*PresetStepVariables`) | `ClaudeCodePresetOptions` on the session: `agent.session<ClaudeCodePresetOptions>(…)` |
| `PresetSessionStepVariables` (`newChat`, `chatIdIndex`) | Removed. `agent.session()` opens a chat, `agent.session({ name })` returns to one ([Sessions](../author/workflows.md#sessions)) |

Most configs passed only `V`; they need no change. Drop a second argument that was a `*PresetStepVariables`.

## `lump-plan`

- `--prompts` is removed. A workflow builds its prompts while it runs. Use `--contexts` or `--plan`.
- The `run: workflow` line and the `run` and `promptsByContext` fields of `--json` are gone.

## Events, history and transcripts

- `stepIndex` is gone from command output events, `keepHistory` entries, the command module's input and `PresentOutputFn`. `stepVariables` on a prompt entry and on the `start` event is replaced by the call's resolved `model`, `extraArgs` and `options`, each only when set. A history entry always has `kind` (`prompt`, `shell` or `workflow`) and a `label`. History files written by 0.11 keep their entries.
- Transcript headers drop the call number: `── UserCard · prompt · <label> (claude-code, session 3f9c2a1b…) ──`.

## `@lumpcode/core`

- `runLump` requires `workflow`. `steps`, `Step`, `Steps`, `PromptFn`, `PostCommandExecFn` and `ExecuteSteps*` are removed.
- `ExecuteStepsFailureData` is `RunLumpFailureData` and `ExecuteStepsFailureReason` is `RunLumpFailureReason`. The abort and timeout reason `stepWalkFailed` is `aborted`.

## The lean lump config

0.12.0 also trims the lump config to `contexts`, `workflow`, `lumpVariables`, `agent`, and the scheduling fields ([Lump config](../config/lump.md)). In 0.12.x a removed field still present fails the load (`lump-plan`, `run`, the worker) with one message that lists each removed field found and its replacement:

```text
Lump fields removed in 0.12.0: getContextListFn (contexts (the same function; call files() instead of reading codeBasePaths)), command (agent: { command }). See https://www.lumpcode.com/docs/reference/migrate-0-12
```

Unknown fields still load, and keys of `lumpVariables` are never checked: Lumpcode only stops reading `model`, `extraArgs`, `agentPermissions` and `outputDetail` there.

### Context sources become `contexts`

`getContextListFn`, `contextMatchFn`, `contextListJson` and `contextOptionsFn` are one field, `contexts`: a list, or a function. Path templates and file scans are kit helpers imported from `lumpcode` ([Contexts](../author/contexts.md)).

| 0.11 | 0.12 |
| --- | --- |
| `getContextListFn` | `contexts`, the same function. It gets `files()` instead of `codeBasePaths`. |
| `contextListJson: [ … ]` | `contexts: [ … ]` |
| `contextListJson: { FILE: 'src/{NAME}.ts' }` | `contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' })` |
| `contextListJson: './list.json'` | A `contexts` function that reads the file |
| `contextOptionsFn` | `fromPathTemplate(template, { options })`, or `options` on each context |
| `contextMatchFn` returning `{ contextName, filePathVariableName }` | `contexts: matchFiles(…)` returning `{ name, variables }` |

```ts config.ts (0.11)
export default defineConfig({
  contextListJson: { FILE: 'src/{NAME}.ts' },
  contextOptionsFn: ({ name }) => (name === 'api' ? { priority: 1 } : undefined),
  // or
  contextMatchFn({ codeBasePath: { isDir, path } }) {
    if (isDir || !path.endsWith('.ts')) return null
    return { contextName: path.replaceAll('/', '_'), filePathVariableName: 'SOURCE' }
  },
  // or
  getContextListFn({ codeBasePaths }) {
    return codeBasePaths.filter((file) => file.path.endsWith('.md')).map((file) => ({ name: file.path.replaceAll('/', '_'), variables: { FILE: file.path } }))
  },
  // or
  contextListJson: './list.json',
})
```

```ts config.ts (0.12)
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig, fromPathTemplate, matchFiles } from 'lumpcode'

export default defineConfig({
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }, { options: ({ name }) => (name === 'api' ? { priority: 1 } : undefined) }),
  // or
  contexts: matchFiles(({ isDir, path }) => {
    if (isDir || !path.endsWith('.ts')) return undefined
    return { name: path.replaceAll('/', '_'), variables: { SOURCE: path } }
  }),
  // or
  async contexts({ files }) {
    return (await files()).filter((file) => file.path.endsWith('.md')).map((file) => ({ name: file.path.replaceAll('/', '_'), variables: { FILE: file.path } }))
  },
  // or
  async contexts({ projectRoot }) {
    return JSON.parse(await readFile(join(projectRoot, '.lumpcode/lumps/docs/list.json'), 'utf8'))
  },
})
```

Write `contexts` before `workflow`, so the workflow sees its variables typed. Variable values can now be any JSON value. A lump without `contexts` fails with `contexts is required: a list of contexts or a function returning one.`

### `command` and the agent keys of `lumpVariables` become `agent`

```ts config.ts (0.11)
export default defineConfig({
  command: 'claude-code',
  lumpVariables: { model: 'sonnet', extraArgs: ['--effort', 'high'], agentPermissions: { permissionMode: 'plan' }, outputDetail: 'quiet', testCommand: 'npm test' },
})
```

```ts config.ts (0.12)
export default defineConfig({
  agent: {
    command: 'claude-code',
    model: 'sonnet',
    extraArgs: ['--effort', 'high'],
    options: { permissions: { permissionMode: 'plan' }, outputDetail: 'quiet' },
  },
  lumpVariables: { testCommand: 'npm test' },
})
```

`agent.command` is a preset tag or an imported module, never a file path: `command: './runAgent.ts'` becomes `import * as runAgent from './runAgent.ts'` and `agent: { command: runAgent }`. A bare command function becomes a module (`defineCommandModule({ command })`). `project.json` and `local.json` keep `command`: it fills in `agent.command`. A template merges with plain JavaScript: `agent: { ...TEMPLATE_AGENT, ...config.agent }`. See [Agents](../author/agents.md).

### `setupFn`, `teardownFn` and `contextRunState` become workflow code

```ts config.ts (0.11)
export default defineConfig({
  setupFn: () => ({ contextRunState: { startedAt: Date.now() } }),
  teardownFn: async () => { await cleanUp() },
  async workflow({ agent, contextRunState }) {
    await agent.prompt('Do the work.')
  },
})
```

```ts config.ts (0.12)
export default defineConfig({
  async workflow({ agent }) {
    const startedAt = Date.now()
    try {
      await agent.prompt('Do the work.')
      return { variables: { startedAt } }
    } finally {
      await cleanUp()
    }
  },
})
```

The result's `variables` are the context's trace: they replace `contextRunState` in history and in `contextResults` (`RunLumpOutput.contextRunStateList` is gone).

### A command module's `setup` and `teardown` become `createSession`

A module that still exports `setup` or `teardown` fails to load. `createSession` creates every session, the default one of `agent.prompt()` included.

```ts .lumpcode/commands/my-agent.ts (0.11)
export const setup = async () => ({ sessionId: await newChat() })
export const teardown = async () => {}
```

```ts .lumpcode/commands/my-agent.ts (0.12)
export const createSession = async () => newChat()
```

### `postSetupWorkspaceFn` and `postSetupWorkspaceCommand` become `prepare` or `project.json`

What the config load needs goes in `envFiles` and `refreshCommand` ([Preparation moves from templates to `project.json`](#preparation-moves-from-templates-to-projectjson)). What only the work needs runs once per branch in `prepare` ([Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch)).

```ts config.ts (0.11)
export default defineConfig({
  postSetupWorkspaceCommand: 'npm run db:seed',
})
```

```ts config.ts (0.12)
export default defineConfig({
  async prepare({ shell }) {
    mustSucceed(await shell('npm run db:seed'), 'seed failed')
  },
  async workflow({ agent }) {
    await agent.prompt('Do the work.')
  },
})
```

`PostSetupWorkspaceFnInput.workspaceStrategy` and the `WorkspaceStrategy` type are gone with them.

### `postTeardownWorkspaceFn` and `postTeardownWorkspaceCommand` become `finish` or `followup`

What ran once after the push, such as opening the pull request, goes in `finish` ([Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch)). It runs in the branch workspace and receives `branch` (set only when the push succeeded) and `contexts` (each with `context`, `result` and `pushed`) instead of `branchName`, `baseBranch`, `contextList` and `contextResults`. `openPrPostTeardown` is replaced by the kit's `openPr`. What keeps listening to the branch after the run, such as answering review comments, goes in a [followup](../author/followups.md), with `onClose` for its cleanup. `PostSetupWorkspaceFnInput` and `PostTeardownWorkspaceFn` are removed.

```ts config.ts (0.11)
import { defineConfig, openPrPostTeardown } from 'lumpcode'

export default defineConfig({
  postTeardownWorkspaceFn: openPrPostTeardown({ provider: 'github' }),
})
```

```ts config.ts (0.12)
import { defineConfig, openPr } from 'lumpcode'

export default defineConfig({
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch === undefined) return // nothing pushed
    return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
```

A `postTeardownWorkspaceCommand` becomes `await shell('<the command>')` in `finish`.

### Module paths become imports

A function field (`contexts`, `prepare`, `workflow`, `finish`, `followup`, `disabled`) takes a function only. A string fails with `Function fields take a function since 0.12.0, not a module path`.

```ts config.ts (0.11)
export default defineConfig({
  workflow: './workflow.ts',
})
```

```ts config.ts (0.12)
import workflow from './workflow.ts'

export default defineConfig({
  workflow,
})
```

### `skipCommitAndPush` becomes `push: false` or shared mode

```ts config.ts (0.11)
export default defineConfig({
  skipCommitAndPush: true,
})
```

```ts config.ts (0.12)
export default defineConfig({
  async workflow({ agent }) {
    await agent.prompt('Do the work.')
    return { push: false }
  },
})
```

To try a lump without publishing anything, run it in shared mode (`"mode": "shared"` in `local.json`): it never pushes.

### `push: false` holds back one context only

With several contexts per branch, `push: false` used to stop the branch: no further contexts and no push. Now it concerns its own context only. On a worker, that context's changes are discarded and it stays `toDo`, while the other contexts run and are pushed. A batch where every context returns `push: false` pushes nothing and is not a failure. In shared mode `push` is ignored. A throw still stops the branch. See [When a context is not pushed](../start/run.md#when-a-context-is-not-pushed).

```ts config.ts (0.11)
// push: false on the second of three contexts: nothing pushed
if (!tests.succeeded) return { push: false }
```

```ts config.ts (0.12)
// push: false on the second of three contexts: the first and the third are pushed
if (!tests.succeeded) return { push: false, message: 'Tests red.' }
```

## Daemons become groups

0.12.0 replaces daemons with one **worker** per project: background processes that `lumpcode start` launches, and that run the lumps of the committed [groups](../config/groups.md) on their schedules. Branches and marker commits are unchanged, so every context keeps its status.

### Stop the 0.11 daemons once

After `npm i -g lumpcode`, `lumpcode start` refuses while a 0.11 daemon or supervisor of the project is still alive. On each worker, once:

```bash
npm i -g lumpcode
lumpcode stop    # stops the 0.11 daemons and their supervisor, removes their files
```

Then convert your daemon files (below), push the groups, and run `lumpcode start`.

### Convert daemon files

Files under `.lumpcode/daemons/` are no longer read. While your primary branch has daemon files and no group, `start`, `worker-status` and `worker-log` print a warning that links here, and the worker suppresses the implicit `default` group so it schedules nothing until you migrate or delete `.lumpcode/daemons/`: only `lumpcode run` starts work.

The conversion is mechanical. For each `.lumpcode/daemons/<id>.json` (or `.yml`, `.yaml`):

1. Move it to `.lumpcode/groups/<id>.json`, same name and format.
2. Rename `cronSetup` to `cron`. A file without `cronSetup` needs nothing: a group also fires every five minutes by default. A `cron` string runs in UTC, where 0.11 ran `cronSetup` in the worker host's local time: on a host not set to UTC, a cron at fixed hours (`0 7 * * *`) becomes `{ "expression": "0 7 * * *", "timezone": "Europe/Paris" }` with the host's time zone, or it fires at another hour. A cron with no fixed hour (`*/5 * * * *`) needs no time zone.
3. Keep `discoveryBranch`, `include`, `exclude` and `disabled` as they are.
4. Delete `maxParallelRun`. Concurrency is per project now: `maxParallelRun` in each worker's [local config](../config/local.md), or `lumpcode start --maxParallelRun`.
5. Delete `maxRunsPerTrigger`. It is ignored with a warning; [weights](../config/groups.md#weights) share runs between lumps instead.
6. Point `$schema` at `https://lumpcode.com/schemas/groupConfig.schema.json`. `daemonConfig.schema.json` is no longer published.

```json .lumpcode/daemons/triage.json (0.11)
{
  "$schema": "https://lumpcode.com/schemas/daemonConfig.schema.json",
  "discoveryBranch": "main",
  "include": ["triage"],
  "cronSetup": "0 7 * * *",
  "maxParallelRun": 2
}
```

```json .lumpcode/groups/triage.json (0.12)
{
  "$schema": "https://lumpcode.com/schemas/groupConfig.schema.json",
  "discoveryBranch": "main",
  "include": ["triage"],
  "cron": "0 7 * * *"
}
```

> [!WARNING]
> A group covers its lumps on every branch they are discovered on, whatever branch the group file is committed on. A daemon only ran the lumps of its own `discoveryBranch`, so a lump that also has lines on other branches (`primaryBranches` with globs, a lump with several `discoveryBranches`) now runs there too. To keep such a lump on one branch, narrow the lump's `discoveryBranch`.

**The global daemon.** A plain `lumpcode start`, without a daemon file, ran every lump every five minutes. Its group is:

```json .lumpcode/groups/global.json
{
  "$schema": "https://lumpcode.com/schemas/groupConfig.schema.json",
  "discoveryBranch": "<your primary branch>",
  "cron": "*/5 * * * *"
}
```

`lumpcode setup` and `lumpcode project-setup` write that file for new projects. A daemon started with `--include`, `--exclude` or `--cronSetup` on the command line becomes a group file with the same values. A lump covered by two groups gets turns from both, so add it to one group or `exclude` it from the other.

Commit the groups on the branch their `discoveryBranch` names and push. There is no conversion command; this prompt does it with your coding agent:

```text prompt
Convert this repo's Lumpcode daemon files to groups (Lumpcode 0.12). Follow https://www.lumpcode.com/docs/reference/migrate-0-12.md, section "Daemons become groups".

For every file in .lumpcode/daemons/ (.json, .yml, .yaml):
1. Write .lumpcode/groups/<same file name>, in the same format.
2. Copy discoveryBranch, include, exclude and disabled unchanged.
3. Rename cronSetup to cron, same value. Without cronSetup, leave cron out. Lumpcode 0.11 ran cronSetup in the worker host's local time and 0.12 runs a cron string in UTC: when the cron has fixed hours, ask me the workers' time zone and, unless it is UTC, write cron as { "expression": <the value>, "timezone": <that IANA time zone> }.
4. Drop maxParallelRun and maxRunsPerTrigger. Name every dropped value in your summary.
5. In a JSON file, set "$schema" to "https://lumpcode.com/schemas/groupConfig.schema.json".
6. Delete the daemon file, then .lumpcode/daemons/ once it is empty.

The only keys a group accepts are $schema, discoveryBranch, include, exclude, weights, cron and disabled.

If there is no daemon file, write .lumpcode/groups/global.json with "$schema" as above and "discoveryBranch" set to the primary branch of .lumpcode/project.json (primaryBranch, or the first exact entry of primaryBranches). If there are daemon files, ask me whether the workers also run a plain `lumpcode start`; only then add that global group, with an exclude for the lumps another group already covers.

Tell me which lumps have lines on more than one discovery branch: a group runs its lumps on all of them.

Do not commit, push, or open a pull request. Show me the diff and the summary.
```

### Removed commands and options

They fail with a message naming the replacement. There are no aliases.

| Removed | Use instead |
| --- | --- |
| `daemon-status` | `worker-status` |
| `daemon-log`, `supervisor-log` | `worker-log` (`--process supervisor` for the supervisor's lines) |
| `supervise` | `start` |
| `start --include`, `--exclude`, `--lumpName`, `--daemonId`, `--cronSetup`, `--superviseOnly` | Commit a [group](../config/groups.md) |
| `start --foreground` | `start`, then `worker-log`, which follows the log |
| `stop --all`, `stop --daemonId` | `stop` stops the whole worker. To stop one schedule, set `"disabled": true` in its group and push. |

`restart` takes no `--daemonId` either. `transcript --stamp` became `transcript --execution <id>`; ids come from `transcript --list` and `worker-status`. See [Commands](commands.md#worker).

### Each run gets its own worktree

- **`workspaceStrategy` is removed.** A worker gives every run its own execution worktree under `.lumpcode/worktrees/`. The key in `local.json` prints a warning and is ignored; delete it. `maxParallelRun` now applies to every worker. Shared `run` still works in your current checkout.
- **A worker needs linked git worktrees.** A repo that cannot use them cannot run a worker. It also needs git 2.33 or newer.
- **The main worktree is dedicated.** The worker switches the clone's own checkout between discovery branches to read lumps there, and discards any change in it. It was already wiped before each run in 0.11; never edit in it.
- **`maxDiscoveryWorktrees`** in `local.json` caps the checkouts the worker reads lumps in: the clone itself plus `.lumpcode/discovery/<n>/`. It defaults to `maxParallelRun`. On a small disk, set it to `1`. The worker keeps `.lumpcode/discovery/` out of git itself; new projects also get `/discovery/` in `.lumpcode/.gitignore`.
- **Old worktrees.** A 0.11 `worktree` worker left unlocked worktrees under `.lumpcode/worktrees/`. The worker's first cleanup pass after `start` removes them. Nothing to do.

How the worker uses its worktrees: [The worker's worktrees](../start/run.md#the-workers-worktrees).

### Preparation moves from templates to `project.json`

Every discovery worktree and execution worktree starts fresh, and the worker loads the lump config, its imports and its contexts there before any workflow code runs. A template's `postSetupWorkspaceFn` that copies `.env` files or runs `npm ci` comes too late. Move it to [project config](../config/project.md):

| In the 0.11 template | In `project.json` |
| --- | --- |
| Copy `.env` files into the worktree | `envFiles`: globs of ignored files to copy, for example `[".env", ".env.*", "**/.env"]` |
| `npm ci` (or another install) | `refreshCommand`: `npm install`, not `npm ci`, which deletes `node_modules` every time the worktree moves |

```json .lumpcode/project.json
{
  "$schema": "https://lumpcode.com/schemas/projectConfig.schema.json",
  "projectName": "my-monorepo",
  "primaryBranch": "dev",
  "envFiles": [".env", ".env.*", "**/.env"],
  "refreshCommand": "npm install && npm run build"
}
```

Then delete the copy and the install from your template. Work that only the workflow needs, such as seeding a database or generating files, moves into [`prepare`](../author/workflows.md#prepare-and-finish-a-branch).

### A dedicated `lumpcode run` runs in its own worktree

On a worker clone, `lumpcode run` now executes in its own execution worktree, like the worker, not in the clone's checkout. Its process's current directory is the main worktree: code that writes files through relative paths must write them under `workspacePath` instead.

### Native Windows

Native Windows is not supported from 0.12.0, and CI no longer runs on it. WSL 2 is supported as Linux: keep the WSL VM running while the worker works, keep the repo on the Linux filesystem (not under `/mnt/c`), and install your agent CLI inside WSL.
