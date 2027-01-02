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
| `git` | Fetches, commits and pushes to another branch: [Commit and push to another branch](#commit-and-push-to-another-branch). |
| `log` | Writes a line to the run log and the transcript. |
| `workspacePath` | The branch workspace, where the agent and `shell` run. |
| `projectRoot` | The project workspace. |
| `lumpVariables` | The lump's `lumpVariables`: your own data. |
| `prepareResult` | The value returned by `prepare` for this branch (`undefined` when `prepare` is omitted): [Prepare and finish a branch](#prepare-and-finish-a-branch). |
| `signal` | Aborts when the run stops or times out. Pass it to your own `fetch` or child processes. `agent` and `shell` already use it. |

## Talk to the agent

`agent.prompt(text)` sends a prompt to the lump's `agent.command` (a preset tag such as `claude-code` or `grok`, or a [custom command](agents.md)), with its options typed from that command. Every call to `agent.prompt` goes to the same session, so the agent keeps the conversation.

`agent.session()` opens a new session, and `session.prompt(text)` continues it ([Sessions](#sessions) covers names and sessions that outlive the workflow). Pass a command to use another agent, and options to change the model or the agent's own options for that session:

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

On a succeeded prompt, `output` is the agent's final answer: with every preset, the text of its last message after its last tool call, without event framing or stderr. A turn that ends on a tool call gives `''`. On a failed or timed-out prompt, `output` is the raw stdout and stderr. History and the transcript always keep the raw output. A custom command module returns raw output unless it exports `extractAnswer` ([Custom command module](agents.md#custom-command-module)).

Presets load the first time a workflow uses them.

## Structured answers

Pass `answerFormat` to a prompt when you need data, not text. It takes a plain JSON Schema or a Standard JSON Schema such as a Zod (4.2 or later), Valibot or ArkType schema. On success, `output` is the parsed and validated value, typed by the schema:

```ts
import { z } from 'zod'
import { mustSucceed } from 'lumpcode'

const Pr = z.object({ title: z.string(), body: z.string() })

async workflow({ agent }) {
  const { output } = mustSucceed(await agent.prompt('Describe the uncommitted diff as a PR.', { answerFormat: Pr }))
  output.title // string
}
```

With a plain JSON Schema, name the type yourself: `agent.prompt<{ title: string }>(text, { answerFormat: schema })`. Without one, `output` is a `JsonValue`.

Presets that have a schema flag (`claude-code`, `codex`, `antigravity`, `grok`) pass the schema to the agent; the others add it to the prompt ([Agents](agents.md#structured-answers)). Lumpcode always parses the answer as JSON, with one surrounding markdown code fence allowed, and validates it. When a prompt exits 0 but the answer does not match, Lumpcode asks again in the same session, 2 times by default. `{ schema, retries }` changes that; `retries: 0` asks once. A failed, timed-out or aborted prompt is never asked again.

When every answer mismatches, the prompt returns `succeeded: false` with the raw last answer in `output` and the reason in `error`. `mustSucceed` throws with both. `answerFormat` applies to one call: `agent.session()` does not take it.

## Sessions

A session is one conversation with the agent. Lumpcode records every session it opens and deletes it (the record and the agent's own data) when its life ends, so sessions do not pile up on the machine.

### Anonymous sessions

`agent.session()` without a name opens a new session on every call. The writer and the reviewer of [Talk to the agent](#talk-to-the-agent) are two anonymous sessions: the reviewer does not see the writer's conversation. An anonymous session ends with its workflow.

### Names

`agent.session({ name })` gets or creates: the first call with a name creates the session, and every later call with that name returns the same one. `agent.prompt()` uses the session named `'default'`, so `agent.prompt(text)` and `(await agent.session({ name: 'default' })).prompt(text)` continue one conversation. A session keeps the command that created it: opening its name with another command passed explicitly throws.

### Lifespans

```ts
async workflow({ agent }) {
  const writer = await agent.session({ name: 'writer', lifespan: 'context', maxIdleDays: 14 })
  await writer.prompt(writer.resumed ? 'Address the review comments.' : 'Implement the ticket in TICKET.md.')

  const reviewer = await agent.session() // anonymous: ends with this workflow
  await reviewer.prompt('Review the uncommitted diff.')
}
```

| Option | Effect |
| --- | --- |
| `lifespan: 'ephemeral'` | The default. The session ends with the workflow. |
| `lifespan: 'context'` | The session is shared by every run of the context and by its [followup](followups.md#sessions), until the context ends. |
| `maxIdleDays` | `'context'` only. The session is deleted after this many days without a prompt. Default 30. Set a large value to accept the risk of never losing it. Passing it on an existing session replaces the recorded value. |
| `fresh: true` | Deletes any session with this name, then creates a new one. Use it to start over on purpose. |

`lifespan` only applies when the session is created. Repeating the session's own lifespan is fine; another one throws (`Session "writer" is context; it cannot be opened as 'ephemeral'.`). `lifespan`, `maxIdleDays` and `fresh` need a `name`.

`session.resumed` is `true` when the session was created by an earlier run of the context and picked up by this one, `false` when this call created it. `session.name` and `session.lifespan` are readable too.

A `'context'` session is picked up only in the same workspace path, because agents store their sessions per folder. A lump with one context per branch always runs a context in the same worktree path, so it gets its session back. A lump with several contexts per branch gets a new worktree path each run, so each run gets a new session: the old one is replaced and the run logs `Session "<name>" of <context> replaced (other workspace path).`. The session is also replaced when the lump's default command changed or the agent no longer has it. Which agents resume: [Agents](agents.md#sessions-per-preset).

### What ends a session

- An ephemeral session ends with its workflow, however the workflow ends. If the process was killed, the session is cleaned up soon after.
- A `'context'` session ends when its context is finished (its `LUMP:` line merged) and no followup holds it, when the followup holding it closes, after `maxIdleDays` without a prompt, when another session takes its name (`fresh: true`, or a run in another workspace path), or when it is deleted: `await session.delete()` in a workflow, or [`lumpcode session-delete`](../reference/commands.md#lumpcode-session-delete).

The sessions of a killed run, idle ones and those of finished contexts are cleaned up by the worker within a minute, and at the start of each `lumpcode run`: without a worker, they wait for your next `lumpcode run`.

A `'context'` session cleaned up while a workflow or followup still holds it continues in a new session on its next prompt, and the run logs `Session "<name>" of <context> was deleted; continuing in a new session.`. When a newer session took its name, the older handle's next prompt throws `Session "<name>" of <context> was replaced by a newer one.`. After `session.delete()`, the handle's `prompt()` throws, and a later `agent.session({ name })` creates a new session.

Ephemeral names belong to their workflow. A followup and a workflow of the same context that both call `agent.prompt()` get two separate `'default'` sessions; only `'context'` sessions are shared. How a followup's own sessions live: [Write a followup](followups.md#sessions).

### Resume or fork a session by hand

`lumpcode session-list` shows every session of the project on this machine with its full id; `--json` adds its `cwd`, the workspace it was created in. A workflow can also log `session.sessionId`. Run the agent there to pick the conversation up yourself:

```bash
cd <cwd> && claude --resume <id>                  # continue it
cd <cwd> && claude --resume <id> --fork-session   # branch off a copy
```

Continuing a `'context'` session by hand mixes your turns into the conversation the next run picks up. Forking leaves it as it was.

## Run commands

```ts
const tests = await shell('npm test')
const lint = await shell({ executable: 'npx', args: ['eslint', 'src'] }, { timeoutMillis: 120_000 })
```

`shell` takes a command string (run with `sh -c`) or `{ executable, args }`, and optional `cwd`, `env`, `timeoutMillis` and `label`. It runs in the branch workspace and returns `{ output, succeeded, exitCode, timedOut }`, where `output` holds stdout and stderr together. A red command does not throw.

## Commit and push to another branch

`git` covers the git writes a workflow may need besides the run's own commit and push, such as a coordinator that updates `feature/<name>`. Use it instead of running `git fetch`, `git commit` or `git push` through `shell`: it waits for other runs that write to the same repository, and it never pushes the run's work branch.

```ts
await git.fetch(['feature/umbrella'])
const { committed } = await git.commit({ message: 'Update the umbrella plan' })
if (committed) await git.push({ to: 'feature/umbrella' })
```

| Method | What it does |
| --- | --- |
| `fetch(refs?)` | Updates `origin/*` (only the given branches when `refs` is set) without touching local branches or the working tree. `fetch([])` does nothing. |
| `commit({ message })` | Stages everything (`git add -A`) and commits when there is something to commit. Returns `{ committed }`. An empty message throws. |
| `push({ to, force? })` | Pushes `HEAD` to `origin/<to>`. `to` is required and cannot be the run's own work branch: Lumpcode pushes that one when the workflow returns. A rejected push throws; `force: true` overwrites. |

A commit made with `git.commit` stays on the work branch and ships with the run's push. If the context returns `{ push: false }`, the work branch is reset as usual, but what `git.push` already sent to another branch stays there.

In shared mode, `fetch` still updates `origin/*`, while `commit` and `push` only log a warning and change nothing.

Reading commands (`git log`, `git diff`, `git status`) and local rebases or merges stay in `shell`.

## Decide what happens to the branch

The return value decides. Every field is optional.

| Return | What happens |
| --- | --- |
| nothing, or `{}` | Succeeded. Lumpcode commits and pushes. |
| `{ succeeded: false }` | Still committed and pushed, marked as failing. `openPr` opens the PR as a draft. |
| `{ push: false }` | This context only: nothing is committed, its changes are discarded, and it stays to do for the next pass. The other contexts of the branch still run and are pushed. Ignored in shared mode. |
| `{ message }` | Shown in the run output and the dashboard, and used in the default PR body. |
| `{ commitMessage }` | The subject (and body) of the context's commit. Lumpcode appends `LUMP: <lumpName> - <contextName>` as a trailer. Wins over the lump's `commitMessage`; see [Commit message](../config/lump.md#commit-message). |
| `{ variables }` | The context's trace: stored in its history and in `contextResults`. |
| a thrown error | Not pushed, with the error as the message, and the branch stops. |

Hold a branch back when its work is not worth reviewing:

```ts
const tests = await shell('npm test')
if (!tests.succeeded) {
  return { push: false, message: 'Tests red. Try again next pass.' }
}
```

What happens on a worker, in shared mode, and when every context returns `push: false`: [When a context is not pushed](../start/run.md#when-a-context-is-not-pushed). What happens to the branch after the push (review comments, a PR, closing on merge) belongs in the lump's [`followup`](followups.md).

## Prepare and finish a branch

`prepare` runs once per branch after workspace setup and before the workflow loop. Its return value (a handle, a client, a dev server, a database connection) is passed as `prepareResult` to every `workflow` in the batch and to `finish`.

`finish` runs once per branch in a `finally` block after the workflow loop and push (whenever `prepare` succeeded, or always when `prepare` is omitted). It receives `prepareResult`, `branch` (defined only when the push succeeded), `contexts` (each with `pushed` and normalized `result`), and `failed`. Any JSON value returned by `finish` is forwarded to `followup` as `finishResult`. Errors or timeouts in `finish` (default 5 minutes, overridable via `finishTimeoutMillis`) are logged and never fail the run or block teardown.

```ts
import { defineConfig, mustSucceed, openPr } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts,
  async prepare({ shell }) {
    mustSucceed(await shell('npm run db:seed'), 'seed failed')
    const server = await startDevServer()
    return { server }
  },
  async workflow({ context, agent, prepareResult }) {
    await agent.prompt(`Fix the page at ${prepareResult.server.url}/${context.name}.`)
  },
  async finish({ branch, contexts, workspacePath, prepareResult, signal }) {
    try {
      if (!branch) return
      return await openPr({ provider: 'github', branch, contexts, workspacePath, signal })
    } finally {
      await prepareResult.server.close()
    }
  },
})
```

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
| `mustSucceed` | Returns a succeeded prompt or `shell` result, or throws with the output (and the `answerFormat` error). A succeeded `answerFormat` prompt keeps its typed `output`. |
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
