# Lump config

Every field of `config.ts` in `.lumpcode/lumps/<lumpName>/`. Two pieces are required: where the work comes from, and the `workflow` that does it. Everything else overrides a default.

Preview with `lumpcode lump-plan <lumpName>` before you spend tokens.

## Files

```text .lumpcode/lumps/<lumpName>/
.lumpcode/lumps/<lumpName>/
├── config.ts                 # or config.js
├── contextStatusRecord.json  # cache, refreshed from git
├── history/                  # optional, gitignored, keepHistory
└── transcripts/              # daemon live feed, gitignored, gated on writeTranscripts
```

Load precedence: **`config.ts` > `config.js` > `config.json`**. `lump-create` scaffolds `config.ts` by default, or `config.js` with `--config js`: a `workflow` stub. `--config json` still writes a deprecated `prompt` stub and says so.

`.ts` lump config, hooks, and project/global command modules are transpiled and cached under `.lumpcode/.cache/transpile/` (gitignored). Shipped presets stay `.js`.

| What | `.ts` |
| --- | --- |
| Lump config, `*Fn` paths, `.lumpcode/commands/<name>` | yes (`.ts` before `.js`) |
| Shipped presets | `.js` only |

JSON configs cannot hold a workflow. They are deprecated in 0.11 and removed in 0.12, along with `prompt` and `steps`. The JSON Schema for them is `https://lumpcode.com/schemas/lumpConfig.schema.json`.

## Required

Exactly one [context source](../author/contexts.md) (`contextListJson`, `getContextListFn`, or `contextMatchFn`), and a [`workflow`](../author/workflows.md). Minimal shape is on [write a lump](../author/write-a-lump.md).

```ts config.ts
import { defineConfig } from '@lumpcode/cli-utils'

export default defineConfig({
  command: 'cursor',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  async workflow({ context, agent }) {
    await agent.prompt(`Improve the types in @${context.variables.FILE}.`)
  },
})
```

Older lumps define the work as `prompt` or `steps` instead. Those still run in 0.11 and are removed in 0.12: see [Steps](../author/steps.md).

## Field forms

**Function reference** (`*Fn` fields): an inline function in `config.js` / `config.ts`, or a string path to a `.js` / `.ts` file whose default export is the function. Relative paths resolve from the lump folder.

```ts config.ts
getContextListFn: './tickets.ts'

getContextListFn() {
  return [{ name: 'readme', variables: { FILE: 'README.md' } }]
}
```

**JSON reference** (`contextListJson`): an inline `ContextList` array, a path-template object, or a string path to a JSON file of either shape.

```ts config.ts
contextListJson: './files.json'
```

**`command`**, one of:

- **Tag** — `cursor`, `copilot`, `claude-code`, `opencode`, `codex`, or your module name. Resolved project `.lumpcode/commands/<name>.ts` then `.js`, then the same under `~/.lumpcode/commands/`, then shipped presets (`.js` only).
- **Lump-relative file** — no whitespace, ends in `.ts` or `.js`. Loaded as a command module. `commandName` is the literal string.
- **Inline `CommandFn`** — return `{ executable, args }` or skip. No registry lookup.

Not a shell snippet. Flags go in `executable` + `args`. [Agents](../author/agents.md), [Types](types.md).

```ts config.ts
command: 'cursor'

command: './runAgent.ts'

command: ({ prompt }) => ({ executable: 'my-agent', args: ['-p', prompt] })
```

## Optional top-level fields

| Field | What it does |
| --- | --- |
| `workflow` | One async function per context: `({ context, agent, shell, log, workspacePath, projectRoot, lumpVariables, signal }) => { succeeded, push, message, variables }`. A string path loads a module whose default export is that function. [Write a workflow](../author/workflows.md). |
| `command` | The agent `agent.prompt()` and `agent.session()` use when no command is passed. |
| `timeoutMillis` | Limit for the whole workflow. Omitted: 2 hours. (Steps: default per step, 30 minutes.) |
| `baseBranch` | Exact execution branch. Omit to use the concrete discovery / primary branch. JS/TS may use `({ effectiveDiscoveryBranch, contexts }) => string`. |
| `discoveryBranch` / `discoveryBranches` | Where a dedicated worker finds this lump. Mutually exclusive. Globs allowed. Ignored for `run` in shared mode. |
| `disabled` | Soft-skip on `run` and on the worker (exit 0). Boolean, function, or module path. |
| `maximumNumberOfConcurrentBranches` | Skip the run when that many `lump/<name>/*` branches on origin are still open. A branch stops counting when every `LUMP: <name> - <context>` line it carries is already on a non-lump branch, or when its tip already is. [Day to day](../start/worker.md#day-to-day-on-your-laptop). |
| `numberOfContextsPerBranch` | Default `1`. Raise it to group small diffs. |
| `lumpVariables` | Bag for the workflow, hooks, and preset options (`model`, `agentPermissions`, `extraArgs`, `outputDetail`). |
| `verbose` | Extra engine logs. Also on with `lumpcode run --verbose`. |
| `keepHistory` | Write each call's prompt and output as YAML per context. Gitignored. |
| `writeTranscripts` | Daemon only. Omit or `true` writes the transcript file. `false` skips it. Lump > local > project. |
| `skipCommitAndPush` | `true` skips the worker commit and push. The workflow still runs in the branch workspace. [How a run works](../start/run.md). |
| `branchFn` | Custom work-branch name. Default `lump/<lumpName>/<contexts…>`. |
| `setupFn` / `teardownFn` | Per-context hooks. Teardown always runs; failures are logged and do not block git. |
| `postSetupWorkspaceFn` / `Command` | After generated git setup, in the branch workspace (`npm ci`). Not under the git lock; do not put git mutations here. Mutually exclusive pairs. The function receives `contextResults: []`. |
| `postTeardownWorkspaceFn` / `Command` | Before generated teardown. Same rules. `openPrPostTeardown` hooks in here. The function receives `contextResults`, one per context run on this branch, in run order. The command string does not. |
| `contextOptionsFn` | Only with a `contextListJson` path-template object: attach `priority` / `dependsOnContexts`. |
| `prompt` / `steps` | Deprecated, removed in 0.12. The work as one prompt or a list of steps, instead of `workflow`. [Steps](../author/steps.md). |
| `registerCommands` | Deprecated, removed in 0.12. Extra command tags that appear only inside dynamic `steps`. A workflow needs none. |

There are **no** `setupWorkspaceFn` / `teardownWorkspaceFn` knobs. The CLI generates git setup from `local.json` and `baseBranch`. `lump-plan` skips post-setup / post-teardown commands.

```ts config.ts
import { defineConfig } from '@lumpcode/cli-utils'

export default defineConfig({
  command: 'cursor',
  contextListJson: { FILE: 'src/{NAME}.ts' },
  async workflow({ context, agent }) {
    await agent.prompt(`Improve types in @${context.variables.FILE}.`)
  },
  discoveryBranches: ['dev', 'feature/*'],
  numberOfContextsPerBranch: 1,
  maximumNumberOfConcurrentBranches: 3,
  keepHistory: true,
  disabled: false,
  postSetupWorkspaceCommand: 'npm ci',
})
```

### Commit message

Always:

```text commit
LUMP: <lumpName> - <contextName>
```

Not configurable, so `clean` and status stay aligned. Matched **anywhere in the full message**; `foo` does not match `foo-bar`. Keep the string when squashing.

## Defaults from project / local

`command`, `maximumNumberOfConcurrentBranches`, `keepHistory`, `writeTranscripts`: **lump > local.json > project.json**. `verbose` is local-only (plus the CLI flag). A lump value of `false` or `0` is kept; only `undefined` inherits.

## Status cache

`contextStatusRecord.json` is a cache. Source of truth is still remote git. Refresh with `lumpcode lump-status` or automatically after `run`. Each key is a context name:

```json contextStatusRecord.json
{
  "status": "toDo | branchPushed | finished",
  "contextName": "same-as-key",
  "branchName": "lump/myLump/foo or empty",
  "commitMessage": "LUMP: myLump - foo"
}
```

## History

`keepHistory: true` appends one YAML object per call to `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml` (gitignored): each prompt and `shell` call of a workflow with its output, then the workflow's result. Agent output can contain secrets. History is the after-the-fact record.

A daemon writes the live feed to `.lumpcode/lumps/<lumpName>/transcripts/<branch>/<stamp>.log` (gitignored, beside `history/`). That file is gated on `writeTranscripts` (omit = on), not `keepHistory`. Read it with `lumpcode transcript`, not by opening the path by hand. `lumpcode run` prints the same feed in the terminal and does not write a transcript.

```yaml history/foo.yaml
- kind: prompt
  label: Add an explicit return type…
  command: cursor
  prompt: Add an explicit return type…
  commandSucceeded: true
  commandResult: …
- kind: shell
  label: 'retry: npm test'
  commandSucceeded: true
  commandResult: …
- kind: workflow
  workflowResult: { succeeded: true, push: true, message: Tests passed. }
```

Typed configs: `defineConfig` from `@lumpcode/cli-utils` (`defineConfig<V, SV>` to refine bags). Signatures: [types](types.md).
