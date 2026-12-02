# Agents

Lumpcode runs the CLI agent you already have. Set `command` to a shipped preset, your own module, or an inline function. In a [workflow](workflows.md), `agent.prompt()` and `agent.session()` use that command, and `agent.session('claude-code')` opens a session with another one.

```ts config.ts
import { defineConfig } from '@lumpcode/cli-utils'

export default defineConfig({
  command: 'grok',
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

1. **Tag**: `"grok"`, `"copilot"`, `"claude-code"`, `"opencode"`, `"codex"`, or your module name.
2. **Lump-relative file**: no whitespace, ends in `.ts` or `.js`. Loaded as a command module. `commandName` is the literal string.
3. **Inline `CommandFn`**: JS/TS only. Return `{ executable, args, env? }` to run, or `null` / `undefined` / nothing to skip (no process).

`agent.session()` takes the same three forms.

Agent flags belong in `executable` + `args`. Resolve order for a tag: project `.lumpcode/commands/<name>.ts` then `.js`, then the same under `~/.lumpcode/commands/`, then shipped presets (`.js` only). `lumpcode reset-presets` restores the shipped files.

```ts config.ts
command: 'grok'

command: './runAgent.ts'

command: ({ prompt }) => ({ executable: 'my-agent', args: ['-p', prompt] })
```

## Shipped presets

| Config value | Binary on `PATH` | Default model flag |
| --- | --- | --- |
| `grok` | `grok` (Grok Build) | omitted when unset |
| `copilot` | `copilot` | `auto` |
| `claude-code` | `claude` | omitted when unset |
| `opencode` | `opencode` | omitted when unset |
| `codex` | `codex` | omitted when unset |
| `cursor` (deprecated) | `cursor-agent`, the legacy Cursor CLI | `auto` |

The Cursor CLI is now Grok Build. Use `grok`; the `cursor` preset still drives the legacy `cursor-agent`, warns once per process, and is removed in 0.12.0. `grok models` lists the model ids your plan has.

Claude Code and ChatGPT Codex reject `auto`. Leave `model` unset for those two unless you have a real model id.

Presets run headless. Copilot and Claude Code deny agent `git commit` / `git push`. Grok Build, OpenCode, and Codex do not always; deny git write in those agents. Lumpcode owns marker commits.

## `model` and permissions

Presets read `model`, `agentPermissions`, `extraArgs`, and `outputDetail` from the lump's `lumpVariables`. In a workflow, a session or a single prompt overrides `model`, `permissions` (the preset's `agentPermissions`), and `extraArgs`. They layer: the lump, then the session, then the call.

```ts config.ts
import { defineConfig } from '@lumpcode/cli-utils'

export default defineConfig({
  command: 'claude-code',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  lumpVariables: { model: 'sonnet', outputDetail: 'quiet' },
  async workflow({ context, agent }) {
    const session = await agent.session({ model: 'opus' })
    await session.prompt(`Analyze @${context.variables.FILE}. Do not edit.`)
    await session.prompt(`Apply the safe fixes to @${context.variables.FILE}.`, { model: 'sonnet' })
  },
})
```

Closed types for each preset's options: `GrokPresetLumpVariables`, `CopilotAgentPermissions`, … on `@lumpcode/cli-utils`. `outputDetail` changes only the live feed: `loud` (default) shows assistant text and tool activity; `quiet` keeps assistant text and drops tool activity. History and retries still get the raw command output.

Steps lumps (deprecated) set the same options per step in `stepVariables`, plus the step-only session keys `newChat` and `chatIdIndex`. See [Steps](steps.md).

| Preset | `agentPermissions` |
| --- | --- |
| `grok` | `sandbox` → `--sandbox <profile>`, `allowedTools`, `disallowedTools` |
| `copilot` | `writablePaths`, `denyShell` (preset already denies `git commit` / `git push`) |
| `claude-code` | `permissionMode` (default `acceptEdits`), `allowedTools`, `disallowedTools`, `addDirs`, `bare` |
| `opencode` | `auto` (default on), `agent` |
| `codex` | `sandbox` (default `workspace-write`), `addDirs`; `dangerouslyBypassApprovalsAndSandbox` only when `true` |
| `cursor` (deprecated) | `cursorConfigDir` → `CURSOR_CONFIG_DIR` |

`extraArgs` is a string list passed to the harness as is. A session or call list replaces the lump list, and `[]` clears it. Each preset appends the list after its own arguments. Codex places the list before `resume`, where the strings are `codex exec` options.

Effort goes through `extraArgs`, or the model id when the agent encodes it there. If `extraArgs` is ignored after an upgrade, run `lumpcode reset-presets`.

```ts config.ts
lumpVariables: { extraArgs: ['-c', 'model_reasoning_effort=high'] }
```

Unattended legacy Cursor CLI (`cursor` preset, deprecated): a dedicated `cli-config.json` that denies `git commit` / `git push`, pointed at with `agentPermissions.cursorConfigDir`:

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

```ts .lumpcode/commands/my-agent.ts
import { defineCommand } from '@lumpcode/cli-utils'

export const command = defineCommand(({ prompt }) => ({
  executable: 'my-agent',
  args: ['--message', prompt],
}))
```

A workflow passes `sessionId` into `command`: use it as the chat id so every prompt of a session lands in the same conversation. Optional `setup` and `teardown` compose with the lump’s `setupFn` / `teardownFn` (lump setup first; teardown reversed). Command setup state lives at `contextRunState["<commandName>Setup"]`. `setup` may return a session id, which becomes the default session for `agent.prompt()`, and `createSession` may open another chat. See [Command module](../config/types.md#command-module).

Same skip contract as inline `command`: return nothing and no process runs.

```ts .lumpcode/commands/my-agent.ts
import { defineCommand } from '@lumpcode/cli-utils'

export const command = defineCommand(({ prompt }) => {
  if (prompt.trim() === '') return
  return { executable: 'my-agent', args: ['--message', prompt] }
})
```

The agent `cwd` is the **branch workspace** (`workspacePath`). `projectRoot` is the source checkout that contains `.lumpcode/`. On a laptop `run` those are the same folder. On a worker they differ when `workspaceStrategy` is `worktree`.

Signatures: [types](../config/types.md).

## Skill versus the agent inside a lump

`npx skills add lumpcode/skills` helps the agent **in your editor** write lumps. It is not invoked when a lump runs. The lump’s `command` is.
