# Migrate to 0.11

0.11.0 adds workflows: a lump's `workflow` function drives the agent, runs checks, and decides what gets pushed. Steps still run in 0.11, with a warning. 0.12.0 removed them: see [Migrate to 0.12](migrate-0-12.md). The breaking changes are in `@lumpcode/recipes`.

`^0.10.x` ranges do not pick up 0.11.0, so nothing changes until you edit the versions yourself:

```bash
npm install -g @lumpcode/cli@0.11
npm install @lumpcode/cli-utils@0.11 @lumpcode/recipes@0.11
```

## Recipes renamed

The plain recipe names now mean the workflow versions. The steps versions take a `…Steps` name. There are no aliases.

| 0.10 name | 0.11 workflow version | 0.11 name of the 0.10 behavior (deprecated) |
| --- | --- | --- |
| `featureBacklog` | `featureBacklog` | `featureBacklogSteps` |
| `backlog` | `backlog` | `backlogSteps` |
| `abstractionFinder` | `abstractionFinder` | `abstractionFinderSteps` |
| `abstractionBacklog` | `abstractionBacklog` | `abstractionBacklogSteps` |
| `retryUntilGreen` | `retryUntilGreen` | `retryUntilGreenSteps` |

You have two choices:

- **Keep the 0.10 behavior for now.** Rename the import to the `…Steps` name. The options are unchanged. You get a deprecation warning, and you will have to move before 0.12.0.
- **Move to the workflow version.** The options that took steps change, as shown below. If you passed none of them, `featureBacklog`, `abstractionFinder` and `abstractionBacklog` work under the same name with no edit. `backlog` always needs the edit, because every stage defines its own steps.

```ts
// Keep the 0.10 behavior
import { featureBacklogSteps } from '@lumpcode/recipes'
export default featureBacklogSteps({ configUrl: import.meta.url })
```

## `featureBacklog`: `promptFns` becomes `prompts`

Before:

```ts config.ts
export default featureBacklog({
  configUrl: import.meta.url,
  implValidateCommand: 'npm test',
  promptFns: {
    impl: ({ context }) => `Implement ${context.variables.TASK}. Write learnings.md.`,
  },
})
```

After:

```ts config.ts
export default featureBacklog({
  configUrl: import.meta.url,
  implValidateCommand: 'npm test',
  prompts: {
    impl: ({ context }) => `Implement ${context.variables.TASK}. Write learnings.md.`,
  },
})
```

A prompt is a string, or `({ context, lumpVariables }) => string`. There is no `stepIndex` or `contextRunState`. A function `implValidateCommand` takes the same `{ context, lumpVariables }` and returns a command string, `{ executable, args }`, or `null` to skip the check. A string is unchanged. `maxAttempts` (default 3) sets how many fix prompts follow a red check.

## `backlog`: `stages.<name>.steps` becomes `workflow`

Before:

```ts config.ts
export default backlog({
  configUrl: import.meta.url,
  stages: {
    fix: {
      completion: 'moveToDone',
      steps: [{ promptTemplate: 'Fix this bug: {TASK}' }],
    },
  },
  resolveItem: () => ({ stage: 'fix' }),
})
```

After:

```ts config.ts
export default backlog({
  configUrl: import.meta.url,
  stages: {
    fix: {
      completion: 'moveToDone',
      async workflow({ context, agent }) {
        await agent.prompt(`Fix this bug: ${context.variables.TASK}`)
      },
    },
  },
  resolveItem: () => ({ stage: 'fix' }),
})
```

`moveToDone` still moves the item after the stage, including when the workflow returns `succeeded: false`.

## `abstractionFinder` and `abstractionBacklog`

| Recipe | 0.10 option | 0.11 option |
| --- | --- | --- |
| `abstractionFinder` | `steps` (replaced the default prompt) | `workflow` (`scanCommand` still runs first) |
| `abstractionFinder` | `scanCommand` as a steps `commandFn` | `scanCommand` as a string, `{ executable, args }`, or a function of the workflow input |
| `abstractionBacklog` | `implSteps` | `workflow` |
| `abstractionBacklog` | `implValidateCommand` as a steps `commandFn` | `implValidateCommand` as a string, `{ executable, args }`, or `({ context, lumpVariables }) => …` |

A string `scanCommand` or `implValidateCommand` works as before.

## `retryUntilGreen`: new signature

The 0.10 `retryUntilGreen` returned steps. It is now `retryUntilGreenSteps`, unchanged. The new `retryUntilGreen` is an async function you call inside a workflow.

Before:

```ts config.ts
export default defineConfig({
  contextListJson: { TICKET: 'tickets/{NAME}.md' },
  steps: retryUntilGreen({
    steps: [{ promptTemplate: 'Implement the ticket in @{TICKET}.' }],
    validationCommandFn: () => shellCommand('npm test'),
    maxIterations: 3,
  }),
})
```

After:

```ts config.ts
export default defineConfig({
  contextListJson: { TICKET: 'tickets/{NAME}.md' },
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      check: 'npm test',
      prompt: `Implement the ticket in @${context.variables.TICKET}.`,
      maxAttempts: 3,
    })
    return { succeeded: green.succeeded }
  },
})
```

It takes `{ session, shell, check, prompt?, maxAttempts?, fixPrompt? }` and returns `{ succeeded, attempts, lastCheck }`. A check that stays red does not throw. Return `push: false` to hold the branch back; there is no `pushOnValidationFailure` and no `__VALIDATION_FAILED__` variable.

## `desc.yml`: `workflow` becomes `stages`

Backlog items list their stages under `stages`:

```yaml desc.yml
# Before
workflow: [req, testImpl, impl]
# After
stages: [req, testImpl, impl]
```

`workflow` is a deprecated alias. It still runs and warns once per item each time the list is read. Setting both fails. `featureBacklogSteps` still reads `workflow` only.

## The `workflow` field and its timeout

A lump config takes a `workflow` function. See [Write a workflow](../author/workflows.md). Its `timeoutMillis` limits the whole workflow and defaults to 2 hours. For a steps lump it is still the limit per step, 30 minutes by default. When the workflow runs out of time, the running call is stopped and the context is not pushed.

## Deprecated, removed in 0.12.0

These still run in 0.11 and were removed in 0.12.0 ([Migrate to 0.12](migrate-0-12.md)). A lump that runs steps or a `prompt` warns once per lump per process, and `lumpcode lump-plan` shows the warning every time.

- `steps`, `prompt` and `registerCommands` in a lump config. Write a `workflow` instead. See [Migrate to 0.12](migrate-0-12.md#steps-become-a-workflow).
- JSON lump configs (`config.json`). A JSON file cannot hold a workflow. Use `config.ts` or `config.js`. `lumpcode setup` no longer offers JSON, and `lumpcode lump-create` writes `config.ts` unless you pass `--config js` or `--config json`.
- The `…Steps` recipes and the steps kit: `retryUntilGreenSteps`, `getValidationLoopSteps`, `requireArtifactStep`, `folderSetTaskDoneStep`, `setTaskDoneStep`, `shellCommand`.

## Lock files: restart every daemon

0.10.2 changed how workspace locks are stored: each attempt writes its own lock file. 0.11.0 still writes the legacy `<hash>.lock.json` as well, so a 0.10.x process on the same machine sees the folder as busy.

After upgrading to 0.11, every daemon on the machine had to be stopped (`lumpcode stop --all` in 0.11) and started again, so none kept running an older version. From 0.12.0, daemons are replaced by the worker: see [Daemons become groups](migrate-0-12.md#daemons-become-groups). Do not delete lock files by hand. A later release stops writing the legacy file, and from then on 0.10.x and that release must not run at the same time on one machine.
