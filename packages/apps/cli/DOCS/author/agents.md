# Agents

Lumpcode runs the CLI agent you already have. Set `command` to a shipped preset, your own command module, or an inline function. In a [workflow](workflows.md), `agent.prompt()` and `agent.session()` use that command, and `agent.session('claude-code')` opens a session with another one.

```ts config.ts
import { defineConfig } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  async workflow({ context, agent }) {
    await agent.prompt(`Tighten the types in @${context.variables.FILE}.`)

    const reviewer = await agent.session('claude-code', { model: 'claude-opus-5-5' })
    await reviewer.prompt(`Review the uncommitted diff of @${context.variables.FILE} and fix what is wrong.`)
  },
})
```

A preset loads the first time a workflow uses it, so a second agent needs nothing else in the config.

The lump field `command` is not a shell line. It is one of:

1. **Tag**: `"cursor"`, `"copilot"`, `"claude-code"`, `"opencode"`, `"codex"`, or your module name.
2. **Lump-relative file**: no whitespace, ends in `.ts` or `.js`. Loaded as a command module. `commandName` is the literal string.
3. **Inline module or command function**: JS/TS only. An `AgentCommandModule` object, or its `command` alone. `command` returns `{ executable, args, env? }` to run, or `null` / `undefined` / nothing to skip (no process).

`agent.session()` takes the same three forms.

Agent flags belong in `executable` + `args`. Resolve order for a tag: project `.lumpcode/commands/<name>.ts` then `.js`, then the same under `~/.lumpcode/commands/`, then shipped presets (`.js` only). `lumpcode reset-presets` restores the shipped files.

```ts config.ts
command: 'cursor'

command: './runAgent.ts'

command: ({ prompt }) => ({ executable: 'my-agent', args: ['-p', prompt] })
```

## Shipped presets

| Config value | Binary on `PATH` | Default model flag |
| --- | --- | --- |
| `cursor` | `cursor-agent` | `auto` |
| `copilot` | `copilot` | `auto` |
| `claude-code` | `claude` | omitted when unset |
| `opencode` | `opencode` | omitted when unset |
| `codex` | `codex` | omitted when unset |

Claude Code and ChatGPT Codex reject `auto`. Leave `model` unset for those two unless you have a real model id.

Presets run headless. Copilot and Claude Code deny agent `git commit` / `git push`. Cursor, OpenCode, and Codex do not always; deny git write in those agents. Lumpcode owns marker commits.

## `model` and permissions

A preset takes `model`, `extraArgs` and `options` per call: `options.permissions` (the table below) and `options.outputDetail`. A session or a single prompt sets them; how they layer is in [Talk to the agent](workflows.md#talk-to-the-agent). The lump level comes from `lumpVariables`: `model`, `extraArgs`, `agentPermissions` (the lump's `options.permissions`) and `outputDetail` (the lump's `options.outputDetail`).

```ts config.ts
import { defineConfig, type ClaudeCodePresetOptions } from 'lumpcode'

export default defineConfig({
  command: 'claude-code',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  lumpVariables: { model: 'sonnet', outputDetail: 'quiet' },
  async workflow({ context, agent }) {
    const session = await agent.session<ClaudeCodePresetOptions>({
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

A preset tag gives untyped `options`; pass the preset's type to `agent.session<…>()` to check them. Closed types from `lumpcode`: `<Preset>PresetOptions` (`ClaudeCodePresetOptions`, `CursorPresetOptions`, …) per call, `<Preset>PresetLumpVariables` for `lumpVariables`, `<Preset>AgentPermissions` for `permissions`. `outputDetail` changes only the live feed: `loud` (default) shows assistant text and tool activity; `quiet` keeps assistant text and drops tool activity. History and retries still get the raw command output.

| Preset | `options.permissions` (and `agentPermissions`) |
| --- | --- |
| `cursor` | `cursorConfigDir` → `CURSOR_CONFIG_DIR` |
| `copilot` | `writablePaths`, `denyShell` (preset already denies `git commit` / `git push`) |
| `claude-code` | `permissionMode` (default `acceptEdits`), `allowedTools`, `disallowedTools`, `addDirs`, `bare` |
| `opencode` | `auto` (default on), `agent` |
| `codex` | `sandbox` (default `workspace-write`), `addDirs`; `dangerouslyBypassApprovalsAndSandbox` only when `true` |

`extraArgs` is a string list passed to the harness as is. A session or call list replaces the lump list, and `[]` clears it. Each preset appends the list after its own arguments. Codex places the list before `resume`, where the strings are `codex exec` options.

Effort goes through `extraArgs`, or the model id when the agent encodes it there. If `extraArgs` is ignored after an upgrade, run `lumpcode reset-presets`.

```ts config.ts
lumpVariables: { extraArgs: ['-c', 'model_reasoning_effort=high'] }
```

Unattended Cursor: a dedicated `cli-config.json` that denies `git commit` / `git push`, pointed at with `agentPermissions.cursorConfigDir`:

```json cli-config.json
{
  "version": 1,
  "permissions": {
    "allow": ["Write(**)", "Read(**)", "Shell(*)"],
    "deny": ["Shell(git:commit*)", "Shell(git:push*)"]
  }
}
```

```ts config.ts
lumpVariables: {
  agentPermissions: { cursorConfigDir: '/home/worker/.cursor-unattended' },
}
```

## Custom command module

A command module is an `AgentCommandModule<Options>`: a `command` that turns one prompt into a process, and optional `setup`, `teardown` and `createSession`. `Options` is the module's own per-call settings. A file exports those fields by name:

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

In a workflow, `defineCommandModule<Options>` builds the module inline, and `agent.session(module)` takes its `Options` for `options` on the session and every call:

```ts config.ts
import { defineCommandModule, defineConfig } from 'lumpcode'

const myAgent = defineCommandModule<{ approval?: 'ask' | 'never' }>({
  command: ({ prompt, sessionId, options }) => ({
    executable: 'my-agent',
    args: ['--chat', sessionId, ...(options.approval ? ['--approval', options.approval] : []), '--message', prompt],
  }),
})

export default defineConfig({
  command: 'claude-code',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  async workflow({ context, agent }) {
    const session = await agent.session(myAgent, { options: { approval: 'never' } })
    await session.prompt(`Fix @${context.variables.FILE}.`)
  },
})
```

Optional `setup` and `teardown` compose with the lump’s `setupFn` / `teardownFn` (lump setup first; teardown reversed). Command setup state lives at `contextRunState["<commandName>Setup"]`. `setup` may return a session id, which becomes the default session for `agent.prompt()`, and `createSession` may open another chat. See [Command module](../config/types.md#command-module).

Same skip contract as inline `command`: return nothing and no process runs.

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

`npx skills add lumpcode/skills` helps the agent **in your editor** write lumps. It is not invoked when a lump runs. The lump’s `command` is.
