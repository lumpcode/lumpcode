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

1. **Tag**: `"claude-code"`, `"grok"`, `"copilot"`, `"opencode"`, `"codex"`, `"antigravity"`, or your module name.
2. **Imported module**: an `AgentCommandModule` you import in `config.ts` (`import * as myAgent from './agents/my-agent.ts'`). A file path string fails to load.

`agent.session()` takes a tag, a module, or a module's `command` function alone. A command returns `{ executable, args, env? }` to run, or `null` / `undefined` / nothing to skip (no process).

When the lump leaves `agent.command` out, the `command` of [local](../config/local.md) then [project](../config/project.md) config fills it in. `lumpcode lump-plan` prints the resolved agent (`agent: claude-code (model …)`, and `agent` in `--json`).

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

Claude Code, ChatGPT Codex, and Antigravity reject `auto`. Leave `model` unset for those unless you have a real model id.

Presets run headless. Copilot, Claude Code, and Antigravity deny agent `git commit` / `git push`. Grok Build (which runs with `--always-approve`), OpenCode, and Codex do not always; deny git write in those agents. Lumpcode owns marker commits.

The `cursor` preset was removed in 0.12.0; use `grok` ([Migrate to 0.12](../reference/migrate-0-12.md#the-cursor-preset-becomes-grok)).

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

`agent.options`, and the options of `agent.prompt()` and `agent.session()` without a command, are typed from `agent.command` without annotation: `claude-code` gives `ClaudeCodePresetOptions`, an imported module its own `Options`. They stay untyped (`JsonObject`) when the lump sets no `agent.command` (even if local or project config fills it in), in a recipe's workflow, and under a template whose command is a `string` variable rather than a `const`. A session opened with another tag is untyped too; pass the preset's type to check it: `agent.session<CodexPresetOptions>('codex')`. Closed types from `lumpcode`: `<Preset>PresetOptions` (`ClaudeCodePresetOptions`, `GrokPresetOptions`, …), `<Preset>AgentPermissions` for `permissions`, and `AgentOptionsOf<C>`. `outputDetail` changes only the live feed: `loud` (default) shows assistant text and tool activity; `quiet` keeps assistant text and drops tool activity. History and retries still get the raw command output.

| Preset | `options.permissions` |
| --- | --- |
| `grok` | `sandbox` (`--sandbox <profile>`), `allowedTools`, `disallowedTools` (one flag per entry) |
| `copilot` | `writablePaths`, `denyShell` (preset already denies `git commit` / `git push`) |
| `claude-code` | `permissionMode` (default `acceptEdits`), `allowedTools`, `disallowedTools`, `addDirs`, `bare` |
| `opencode` | `auto` (default on), `agent` |
| `codex` | `sandbox` (default `workspace-write`), `addDirs`; `dangerouslyBypassApprovalsAndSandbox` only when `true` |
| `antigravity` | `mode` (default `accept-edits`), `sandbox` (default `true`, with `toolPermission: "proceed-in-sandbox"`), `dangerouslySkipPermissions` (only when `true`), `allow`, `deny` (preset already denies `command(git commit)` / `command(git push)` via `--settings`), `ask`, `addDirs`, `agent`, `disableSlashCommands` |

`extraArgs` is a string list passed to the harness as is. A session or call list replaces the lump list, and `[]` clears it. Each preset appends the list after its own arguments. Codex places the list before `resume`, where the strings are `codex exec` options.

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

## Skill versus the agent inside a lump

`npx skills add lumpcode/skills` helps the agent **in your editor** write lumps. It is not invoked when a lump runs. The lump’s `agent` is.
