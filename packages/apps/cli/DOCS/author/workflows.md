# Write a workflow

A workflow is one async function that does the work for a context: it prompts your agent, runs your commands, and decides what happens to the branch. It is plain TypeScript, so loops, conditions and a second agent are ordinary code. Everything you can code with your agent can become a factory.

## A first workflow

```ts .lumpcode/lumps/returnTypes/config.ts
import { defineConfig, fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/utils/{NAME}.ts' }),
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Add an explicit return type to every export in @${context.variables.FILE}.`,
      check: 'npm run build',
    })
    return {
      succeeded: green.succeeded,
      message: green.succeeded ? 'Build green.' : 'Build still red after 3 fixes.',
    }
  },
})
```

Lumpcode calls `workflow` once per context, in the branch workspace, after the workspace is set up. Each file that matches `src/utils/{NAME}.ts` is one context. The agent edits, `npm run build` checks the result, and on failure the agent gets the output and tries again. When the function returns, Lumpcode commits and pushes the branch.

Prompts are plain strings. Read the context's variables from `context.variables` and build the text yourself.

## What the function receives

| Field | What it is |
| --- | --- |
| `context` | The unit of work: `name` and `variables`. See [Contexts](contexts.md). |
| `agent` | Opens agent sessions and sends prompts. |
| `shell` | Runs a command in the branch workspace. |
| `log` | Writes a line to the run log and the transcript. |
| `workspacePath` | The branch workspace, where the agent and `shell` run. |
| `projectRoot` | The project workspace. |
| `lumpVariables` | The lump's `lumpVariables`: your own data. |
| `once` | Runs a function once per branch and returns its value: [Prepare once per branch](#prepare-once-per-branch). |
| `signal` | Aborts when the run stops or times out. Pass it to your own `fetch` or child processes. `agent` and `shell` already use it. |

## Talk to the agent

`agent.prompt(text)` sends a prompt to the lump's `agent.command` (a preset tag such as `claude-code` or `grok`, or a [custom command](agents.md)), with its options typed from that command. Every call to `agent.prompt` goes to the same session, so the agent keeps the conversation.

`agent.session()` opens a new session, and `session.prompt(text)` continues it. Pass a command to use another agent, and options to change the model or the agent's own options for that session:

```ts
async workflow({ agent }) {
  const writer = await agent.session()
  await writer.prompt('Implement the ticket in TICKET.md.')

  const reviewer = await agent.session('claude-code', {
    model: 'claude-opus-5-5',
    options: { permissions: { permissionMode: 'acceptEdits' } },
  })
  await reviewer.prompt('Review the uncommitted diff and fix what is wrong.')
}
```

Options are `model`, `extraArgs`, `options`, `timeoutMillis` and `label`. `options` holds what the agent itself understands: a preset takes `permissions` and `outputDetail` ([Agents](agents.md#model-and-permissions)), a custom module its own keys. Each one is taken from the call, else the session, else the lump's `agent`. `options` layers per top-level key: a call that sets only `outputDetail` keeps the session's `permissions`, and a key that is set replaces that key's whole value. `label` names the call in the transcript; it defaults to the first line of the prompt.

Every prompt returns `{ output, succeeded, exitCode, timedOut }`. A failed prompt does not throw; check `succeeded`, or wrap it in `mustSucceed`.

To come back to a session later in the same context, pass its id: `agent.session({ sessionId: writer.sessionId })`. A session belongs to the command that opened it; reusing it with another command fails.

Presets load the first time a workflow uses them.

## Run commands

```ts
const tests = await shell('npm test')
const lint = await shell({ executable: 'npx', args: ['eslint', 'src'] }, { timeoutMillis: 120_000 })
```

`shell` takes a command string (run with `sh -c`) or `{ executable, args }`, and optional `cwd`, `env`, `timeoutMillis` and `label`. It runs in the branch workspace and returns `{ output, succeeded, exitCode, timedOut }`, where `output` holds stdout and stderr together. A red command does not throw.

## Decide what happens to the branch

The return value decides. Every field is optional.

| Return | What happens |
| --- | --- |
| nothing, or `{}` | Succeeded. Lumpcode commits and pushes. |
| `{ succeeded: false }` | Still committed and pushed, marked as failing. `openPrPostTeardown` opens the PR as a draft. |
| `{ push: false }` | This context only: nothing is committed, its changes are discarded, and it stays to do for the next pass. The other contexts of the branch still run and are pushed. Ignored in shared mode. |
| `{ message }` | Shown in the run output and the dashboard, and used in the default PR body. |
| `{ variables }` | The context's trace: stored in its history and in `contextResults`. |
| a thrown error | Not pushed, with the error as the message, and the branch stops. |

Hold a branch back when its work is not worth reviewing:

```ts
const tests = await shell('npm test')
if (!tests.succeeded) {
  return { push: false, message: 'Tests red. Try again next pass.' }
}
```

What happens on a worker, in shared mode, and when every context returns `push: false`: [When a context is not pushed](../start/run.md#when-a-context-is-not-pushed).

## Prepare once per branch

`once(fn, key?)` runs `fn` on its first call with that key in the batch (the contexts of one branch) and returns the stored value on every later call, in the same context or a later one. Call it at the start of the workflow for preparation only the work needs: seed a database, start a dev server, build a client.

```ts
async workflow({ context, agent, shell, once }) {
  await once(async () => {
    mustSucceed(await shell('npm run db:seed'), 'seed failed')
  })
  const server = await once(() => startDevServer(), 'server')
  await agent.prompt(`Fix the page at ${server.url}/${context.name}.`)
}
```

- `key` defaults to `'default'`. Use one key per thing you prepare.
- The value can be anything (a handle, a client, a started server). It stays in memory for the batch and is never saved.
- A throw stores nothing: the next call runs `fn` again.
- Calling a key again with a different function logs a warning naming the key and returns the stored value.

What the config load needs (`.env` files, dependencies) comes from `envFiles` and `refreshCommand` instead: [What goes where](../config/project.md#prepare-every-worktree).

## Time limits

The lump's `timeoutMillis` limits the whole workflow. It defaults to 2 hours. When it runs out, the running call is stopped and the context is not pushed.

`timeoutMillis` on a prompt or a `shell` call limits that call only. The call returns with `timedOut: true` and the workflow continues.

## Parallel calls

Calls are promises, so `Promise.all` runs them at the same time:

```ts
const [lint, types] = await Promise.all([shell('npm run lint'), shell('npx tsc --noEmit')])
```

Two sessions can work in parallel. One session takes one prompt at a time. The calls share the branch workspace, so keep parallel agents on different files.

## The kit

`lumpcode` exports helpers for the usual shapes. They are plain functions you call from the workflow.

| Helper | What it does |
| --- | --- |
| `retryUntilGreen` | Runs a check. On failure, prompts the session with the output and checks again, 3 fixes by default. Returns `{ succeeded, attempts, lastCheck }` and does not throw. |
| `requireArtifact` | Prompts until a file exists in the workspace, 2 prompts by default. |
| `mustSucceed` | Returns a succeeded prompt or `shell` result, or throws with the output. |
| `setTaskDone` | Moves a finished ticket from `todo/` to `completed/`. |

```ts .lumpcode/lumps/writeSpecs/config.ts
import { defineConfig, fromPathTemplate, mustSucceed, requireArtifact } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/api/{NAME}.ts', SPEC: 'docs/api/{NAME}.md' }),
  async workflow({ context, agent, shell, workspacePath }) {
    const { FILE, SPEC } = context.variables
    mustSucceed(await shell('npm run lint'), 'lint red before the agent starts')
    const session = await agent.session()
    const spec = await requireArtifact({
      session,
      workspacePath,
      path: String(SPEC),
      prompt: `Write @${SPEC} describing every endpoint in @${FILE}.`,
    })
    return spec.succeeded ? { message: `Wrote ${SPEC}.` } : { push: false, message: `${SPEC} missing.` }
  },
})
```

Whole factories in one call, such as `featureBacklog`, are [recipes](recipes.md).

## Check it before running

```bash
lumpcode lump-plan myLump --contexts
```

`lump-plan` shows the contexts and any config problem, without calling the agent. During a run, each prompt and command gets its own labeled block in the transcript; see [Watch it work](../start/observe.md). `keepHistory: true` also keeps each call's prompt and output in `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml` (gitignored).

`lump-plan` also prints one `authoring:` line per Lumpcode package the lump imports, with its version and where it comes from; see [Packages](../reference/packages.md).
