# Agents

Lumpcode runs the CLI agent you already have. The lump's `agent` field sets it: `{ command, model, extraArgs, options }`, usually once in your [template](recipes.md). In a [workflow](workflows.md), `agent.prompt()` and `agent.session()` use that agent, and `agent.session('claude-code')` opens a session with another one.

```ts config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent }) {
    await agent.prompt(`Tighten the types in @${context.variables.FILE}.`)

    const reviewer = await agent.session('claude-code', { model: 'claude-opus-5-5' })
    await reviewer.prompt(`Review the uncommitted diff of @${context.variables.FILE} and fix what is wrong.`)
  },
})
```

A preset loads the first time a workflow uses it, so a second agent needs nothing else in the config.

`agent.command` is not a shell line. It is one of:

1. **Tag**: `"claude-code"`, `"grok"`, `"copilot"`, `"opencode"`, `"codex"`, `"antigravity"`, `"deepseek-harness"`, or your module name.
2. **Imported module**: an `AgentCommandModule` you import in `config.ts` (`import * as myAgent from './agents/my-agent.ts'`). A file path string fails to load.

`agent.session()` takes a tag, a module, or a module's `command` function alone. A command returns `{ executable, args, env? }` to run, or `null` / `undefined` / nothing to skip (no process).

When the lump leaves `agent.command` out, the `command` of [local](../config/local.md) then [project](../config/project.md) config fills it in. `lumpcode lump-plan` prints the resolved agent (`agent: claude-code (model …)`, or `agent: imported module`, and `agent` in `--json`).

Agent flags belong in `executable` + `args`. Resolve order for a tag: project `.lumpcode/commands/<name>.ts` then `.js`, then the same under `~/.lumpcode/commands/`, then the shipped presets of the running CLI in `~/.lumpcode/commands/presets/<cliVersion>/` ([`reset-presets`](../reference/commands.md#lumpcode-reset-presets)).

## Shipped presets

| Config value | Binary on `PATH` | Default model flag |
| --- | --- | --- |
| `claude-code` | `claude` | omitted when unset |
| `grok` | `grok` | omitted when unset |
| `copilot` | `copilot` | `auto` |
| `opencode` | `opencode` | omitted when unset |
| `codex` | `codex` | omitted when unset |
| `antigravity` | `agy` | omitted when unset |
| `deepseek-harness` | `dsh` | never passed; the model comes from the dsh profile |

Claude Code, ChatGPT Codex, and Antigravity reject `auto`. Leave `model` unset for those unless you have a real model id. DeepSeek Harness (`dsh`) ignores `model`: its headless mode has no model flag, so set the model and provider in your dsh profile.

Presets run headless. Copilot, Claude Code, and Antigravity deny agent `git commit` / `git push`. The Grok Build (which runs with `--always-approve`), OpenCode, Codex, and DeepSeek Harness presets add no such rule; deny git write yourself in those agents (dsh has no per-command deny flag). Lumpcode owns marker commits.

The `cursor` preset was removed in 0.12.0; use `grok` ([Migrate to 0.12](../reference/migrate-0-12.md#the-cursor-preset-becomes-grok)).

### Sessions per preset

Every preset can tell whether a session still exists and delete it, so its `'context'` sessions can be picked up by a later run and every session is cleaned up ([Sessions](workflows.md#sessions)). Where each agent keeps them, and whether a session was seen to resume after its worktree was removed and recreated at the same path:

| Preset | Where the session lives | Deleted by | Resumes after the worktree is recreated |
| --- | --- | --- | --- |
| `claude-code` | `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<folder>/<id>.jsonl` | removing that file and its `<id>/` folder | Yes, verified |
| `codex` | a `rollout-*-<id>.jsonl` under `<CODEX_HOME or ~/.codex>/sessions/` | `codex delete --force <id>` | Yes, verified |
| `copilot` | `<COPILOT_HOME or ~/.copilot>/session-state/<id>/` | removing that folder | Yes, verified |
| `opencode` | its database, found by id from any folder (`opencode export <id>`, or `opencode session export <id>` in 2.x) | `opencode session delete <id>` | Yes, verified |
| `grok` | `<GROK_HOME or ~/.grok>/agent-host/sessions/<id>` or `sessions/<folder>/<id>` | removing both | Yes, verified |
| `antigravity` | listed by `agy conversations list` in the workspace | `agy conversations clean --yes <id>` | Yes, verified |
| `deepseek-harness` | `<DSH_HOME or ~/.dsh>/sessions/<workspace folder>/<id>/`, holding a `session*.jsonl` log | removing that folder | Yes, verified |

The agents' storage comes from their own environment variables, never from prompt options. When `agy` cannot list the conversation (its workspace is gone) or `clean` skips it (open in another process), the data is left and the run logs it.

## `model` and permissions

A preset takes `model`, `extraArgs` and `options`: `options.permissions` (the table below) and `options.outputDetail`. Each is taken from the call, else the session, else the lump's `agent` ([Talk to the agent](workflows.md#talk-to-the-agent)).

```ts config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code', model: 'sonnet', options: { outputDetail: 'quiet' } },
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent }) {
    const session = await agent.session({
      model: 'opus',
      options: { permissions: { permissionMode: 'plan' } },
    })
    await session.prompt(`Analyze @${context.variables.FILE}. Do not edit.`)
    await session.prompt(`Apply the safe fixes to @${context.variables.FILE}.`, {
      model: 'sonnet',
      options: { permissions: { permissionMode: 'acceptEdits' } },
    })
  },
})
```

`agent.options`, and the options of `agent.prompt()` and `agent.session()` without a command, are typed from `agent.command` without annotation: `claude-code` gives `ClaudeCodePresetOptions`, an imported module its own `Options`. They stay untyped (`JsonObject`) when the lump sets no `agent.command` (even if local or project config fills it in), in a recipe's workflow, and under a template whose command is a `string` variable rather than a `const`. A session opened with another tag is untyped too; pass the preset's type to check it: `agent.session<CodexPresetOptions>('codex')`. Closed types from `lumpcode`: `<Preset>PresetOptions` (`ClaudeCodePresetOptions`, `GrokPresetOptions`, …; `DshPresetOptions` for `deepseek-harness`), `<Preset>AgentPermissions` for `permissions`, and `AgentOptionsOf<C>`. `outputDetail` changes only the live feed: `loud` (default) shows assistant text and tool activity; `quiet` keeps assistant text and drops tool activity. History and retries still get the raw command output. A custom command module without a `presentOutput` export streams its raw output whatever `outputDetail` says.

| Preset | `options.permissions` |
| --- | --- |
| `grok` | `sandbox` (`--sandbox <profile>`), `allowedTools`, `disallowedTools` (one flag per entry) |
| `copilot` | `writablePaths` (when set, the agent may read anything, write only those globs, and run shell; unset, all tools are allowed), `denyShell` (preset already denies `git commit` / `git push`) |
| `claude-code` | `permissionMode` (default `acceptEdits`), `allowedTools`, `disallowedTools`, `addDirs`, `bare` |
| `opencode` | `auto` (default on), `agent` |
| `codex` | `sandbox` (default `workspace-write`), `addDirs`; `dangerouslyBypassApprovalsAndSandbox` only when `true` |
| `deepseek-harness` | `permissionMode` (default `workspace-write`; any dsh preset name), `approvalPolicy` (`ask` or `never`, default `never`), `addDirs` (absolute paths, one `--add-dir` each) |
| `antigravity` | `mode` (default `accept-edits`), `sandbox` (default `true`, with `toolPermission: "proceed-in-sandbox"`), `dangerouslySkipPermissions` (only when `true`), `allow`, `deny` (preset already denies `command(git commit)` / `command(git push)` via `--settings`), `ask`, `addDirs`, `agent`, `disableSlashCommands` |

`extraArgs` is a string list passed to the harness as is. A session or call list replaces the lump list, and `[]` clears it. Each preset appends the list after its own arguments. Codex places the list before `resume`, where the strings are `codex exec` options. dsh places it before `--` and the prompt, where the strings are `dsh headless` options.

Effort goes through `extraArgs`, or the model id when the agent encodes it there.

```ts config.ts
agent: { command: 'codex', extraArgs: ['-c', 'model_reasoning_effort=high'] },
```

Unattended Grok Build: deny `git commit` / `git push` with `options.permissions.disallowedTools`, and list what the agent may use with `allowedTools` when you want a closed set:

```ts config.ts
agent: {
  command: 'grok',
  options: {
    permissions: {
      allowedTools: ['Read', 'Edit', 'Bash'],
      disallowedTools: ['Bash(git commit:*)', 'Bash(git push:*)'],
    },
  },
},
```

Rules that apply to every Grok run on the machine go in `~/.grok/config.toml`.

DeepSeek Harness runs each prompt as `dsh headless --json` and always passes `--permission-mode` and `--approval-policy`, so your dsh profile or `DSH_PERMISSION_MODE` cannot make an unattended run wait for an approval. The live feed shows its assistant text, and tool calls at `loud`.

```ts config.ts
agent: {
  command: 'deepseek-harness',
  options: { permissions: { permissionMode: 'workspace-write', addDirs: ['/repo/.git'] } },
},
```

## Custom command module

A command module is an `AgentCommandModule<Options>`: a `command` that turns one prompt into a process, and an optional `createSession`. `Options` is the module's own per-call settings. A file exports those fields by name:

```ts .lumpcode/commands/my-agent.ts
import { defineCommand } from 'lumpcode'

export type MyAgentOptions = { approval?: 'ask' | 'never' }

export const command = defineCommand<MyAgentOptions>(({ prompt, sessionId, model, extraArgs = [], options }) => ({
  executable: 'my-agent',
  args: [
    '--chat', sessionId,
    ...(model ? ['--model', model] : []),
    ...(options.approval ? ['--approval', options.approval] : []),
    ...extraArgs,
    '--message', prompt,
  ],
}))
```

`command` gets the prompt's `sessionId` (always set), `model`, `extraArgs` and `options`, already layered from the call, the session and the lump. Use `sessionId` as the chat id so every prompt of a session lands in the same conversation. `options` is `{}` when nothing is set.

Import it as `agent: { command: myAgent }` (`import * as myAgent from '../../commands/my-agent.ts'`) to make it the lump's agent, with `agent.options` typed by `MyAgentOptions`. In a workflow, `defineCommandModule<Options>` builds a module inline, and `agent.session(module)` takes its `Options` for `options` on the session and every call:

```ts config.ts
import { defineCommandModule, defineConfig, fromPathTemplate } from 'lumpcode'

const myAgent = defineCommandModule<{ approval?: 'ask' | 'never' }>({
  command: ({ prompt, sessionId, options }) => ({
    executable: 'my-agent',
    args: ['--chat', sessionId, ...(options.approval ? ['--approval', options.approval] : []), '--message', prompt],
  }),
})

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent }) {
    const session = await agent.session(myAgent, { options: { approval: 'never' } })
    await session.prompt(`Fix @${context.variables.FILE}.`)
  },
})
```

`createSession` creates every session, the default one of `agent.prompt()` included; without it Lumpcode uses a UUID. A module that exports `setup` or `teardown` fails to load. See [Command module](../config/types.md#command-module).

Two more optional exports let Lumpcode pick a session up and clean it up ([Sessions](workflows.md#sessions)):

```ts .lumpcode/commands/my-agent.ts
import { access, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const chatFile = (sessionId: string) => join(homedir(), '.my-agent', 'chats', `${sessionId}.json`)

export const sessionExists = async ({ sessionId }: { sessionId: string; workspacePath: string }) =>
  access(chatFile(sessionId)).then(() => true, () => false)

export const deleteSession = async ({ sessionId }: { sessionId: string; workspacePath: string }) => {
  await rm(chatFile(sessionId), { force: true })
}
```

| Export | Gets | Without it |
| --- | --- | --- |
| `sessionExists` | `{ sessionId, workspacePath }`, the folder the session was created in. Resolve `true` only when the agent can resume the session. | A `'context'` session is never picked up: each run replaces it with a new one. |
| `deleteSession` | The same. Delete the agent's own data for the session; resolve for an unknown id, throw on a real failure. | The record is removed and the agent's data is left, with one warning. |
| `extractAnswer` | `{ stdout, stderr }` of a succeeded prompt. Return the agent's final answer, or `undefined` when the output is not what you expected. | The prompt's `output` is the raw stdout and stderr. |

`extractAnswer` sets what `prompt()` returns as `output` ([Talk to the agent](workflows.md#talk-to-the-agent)). It is not called on a failed or timed-out prompt. A throw is logged as a warning and the raw output is returned. Every preset exports one:

```ts .lumpcode/commands/my-agent.ts
export const extractAnswer = ({ stdout }: { stdout: string; stderr: string }) =>
  stdout.split('\n').filter((line) => line.startsWith('answer: ')).pop()?.slice('answer: '.length)
```

Lumpcode deletes a session's data with the module that ran it. On a worker, a project command (`.lumpcode/commands/`) is loaded from the latest commit of the discovery branch the run used; after a laptop `lumpcode run`, from your checkout. A global command is loaded from `~/.lumpcode/commands/`. A module passed inline to `agent.session(module)` cannot be loaded again: its sessions are still deleted at the end of the workflow, but one cleaned up later (after a killed process, an idle `'context'` session, `session-delete`) keeps its data, with a warning.

Return nothing from `command` and no process runs:

```ts .lumpcode/commands/my-agent.ts
import { defineCommand } from 'lumpcode'

export const command = defineCommand(({ prompt }) => {
  if (prompt.trim() === '') return
  return { executable: 'my-agent', args: ['--message', prompt] }
})
```

The agent `cwd` is the **branch workspace** (`workspacePath`). `projectRoot` is the main checkout that contains `.lumpcode/`. On a laptop `run` those are the same folder. On a worker clone, the agent works in the run's execution worktree and `projectRoot` is the clone's main worktree ([The worker's worktrees](../start/run.md#the-workers-worktrees)).

Signatures: [types](../config/types.md).

## Structured answers

A prompt with an [`answerFormat`](workflows.md#structured-answers) gives `command` an `answerSchema`: the JSON Schema the answer must match. Pass it to the agent when it has a schema flag, or add it to the prompt:

```ts .lumpcode/commands/my-agent.ts
import { defineCommand } from 'lumpcode'

export const command = defineCommand(({ prompt, sessionId, answerSchema }) => ({
  executable: 'my-agent',
  args: ['--chat', sessionId, '--message', answerSchema ? `${prompt}\n\nReply with ONLY JSON matching this schema: ${JSON.stringify(answerSchema)}` : prompt],
}))
```

Lumpcode parses and validates the answer either way. A command that needs a file, such as a schema file, returns `cleanup` with the process: it runs once the process ends, whatever the outcome, and a throw is logged as a warning.

| Preset | How the schema reaches the agent |
| --- | --- |
| `claude-code` | `--json-schema`; the answer is read from the structured output |
| `codex` | `--output-schema` with a temporary file, removed after the prompt |
| `antigravity` | `--json-schema` |
| `grok` | `--json-schema` |
| `copilot` | added to the prompt |
| `opencode` | added to the prompt |
| `deepseek-harness` | added to the prompt |

## Skill versus the agent inside a lump

`npx skills add lumpcode/skills` helps the agent **in your editor** write lumps. It is not invoked when a lump runs. The lump’s `agent` is.
