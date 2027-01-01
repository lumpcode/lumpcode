# Lump config

Every field of `config.ts` in `.lumpcode/lumps/<lumpName>/`. The folder name is the lump name: letters, digits, `-` and `_` only (`^[a-zA-Z0-9_-]+$`); commands reject any other name and the worker ignores the folder. Two pieces are required: the `contexts` the work comes from, and the `workflow` that does it. Everything else overrides a default.

Preview with `lumpcode lump-plan <lumpName>` before you spend tokens.

## Files

```text .lumpcode/lumps/<lumpName>/
.lumpcode/lumps/<lumpName>/
├── config.ts                 # or config.js
├── contextStatusRecord.json  # cache, refreshed from git
├── history/                  # optional, gitignored, keepHistory
└── transcripts/              # worker live feed, gitignored, gated on writeTranscripts
```

Load precedence: **`config.ts` > `config.js`**. `lump-create` scaffolds `config.ts` by default, or `config.js` with `--config js`: a `workflow` stub.

`.ts` lump config, hooks, and project/global command modules are transpiled and cached under `.lumpcode/.cache/transpile/` (gitignored). Shipped presets stay `.js`.

| What | `.ts` |
| --- | --- |
| Lump config, the modules it imports, `.lumpcode/commands/<name>`, `~/.lumpcode/commands/<name>` | yes (`.ts` before `.js`) |
| Shipped presets | `.js` only |

## Required

[`contexts`](../author/contexts.md), written first, and a [`workflow`](../author/workflows.md). Minimal shape is on [write a lump](../author/write-a-lump.md).

```ts config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent }) {
    await agent.prompt(`Improve the types in @${context.variables.FILE}.`)
  },
})
```

A lump without `workflow` is invalid (`workflow is required.`), so is one without `contexts`, and a folder with only a `config.json` fails to load. In 0.12.x a field removed in 0.12.0 (the old context sources, a top-level `command`, the lifecycle hooks, `steps`, …) fails the load with one message naming each one and its replacement: [Migrate to 0.12](../reference/migrate-0-12.md#the-lean-lump-config).

## Field forms

**Functions** (`contexts`, `prepare`, `workflow`, `finish`, `commitMessage`, `followup`, `disabled`): a function. To keep it in its own file, import it in `config.ts`; a string path there fails to load.

```ts config.ts
import tickets from './tickets.ts'

// inline
contexts: () => [{ name: 'readme', variables: { FILE: 'README.md' } }],
// or imported
contexts: tickets,
```

**`agent.command`**, one of:

- **Tag**: `claude-code`, `grok`, `copilot`, `opencode`, `codex`, `antigravity`, `deepseek-harness`, or your module name. Resolved project `.lumpcode/commands/<name>.ts` then `.js`, then the same under `~/.lumpcode/commands/`, then the [shipped presets](../reference/commands.md#lumpcode-reset-presets).
- **Imported module**: an `AgentCommandModule` you import in `config.ts` (`import * as myAgent from './agents/my-agent.ts'`). No registry lookup.

Not a file path and not a shell snippet. [Agents](../author/agents.md), [Types](types.md).

```ts config.ts
agent: { command: 'claude-code', model: 'sonnet' },

agent: { command: myAgent },
```

## Optional top-level fields

| Field | What it does |
| --- | --- |
| `contexts` | The units of work: a list, or a function of `{ projectRoot, discoveryBranch, lumpVariables, trigger, files }`. Required. [Contexts](../author/contexts.md). |
| `prepare` | Optional. Runs once per branch after workspace setup, before the workflow loop: `({ contexts, lumpVariables, projectRoot, workspacePath, shell, log, signal }) => P`. Its return value is passed as `prepareResult` to `workflow` and `finish`. [Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch). |
| `workflow` | One async function per context: `({ context, agent, shell, git, log, prepareResult, workspacePath, projectRoot, lumpVariables, signal }) => { succeeded, push, message, commitMessage, variables }`. Required. [Write a workflow](../author/workflows.md). |
| `finish` | Optional. Runs once per branch in `finally` after the workflow loop and push: `({ branch, contexts, prepareResult, failed, lumpVariables, projectRoot, workspacePath, shell, log, signal }) => FR \| void`. Any JSON return value is passed to `followup` as `finishResult`. Errors and timeouts are logged, never fail the run. [Prepare and finish a branch](../author/workflows.md#prepare-and-finish-a-branch). |
| `commitMessage` | Optional. The commit message of a context whose workflow returned none: `({ lumpName, context, lumpVariables, baseBranch, result }) => string`. See [Commit message](#commit-message). |
| `followup` | Optional. One async function per dedicated run, after its push and `finish`: `({ branch, contexts, finishResult, workspacePath, projectRoot, lumpVariables, shell, log, lock, git, once, state, close, onClose }) => void`. Registers listeners and returns within 5 minutes; lives in its own process until the branch is merged or deleted, or until it is closed. Never in shared mode. [Write a followup](../author/followups.md). |
| `lumpVariables` | Your own data for `contexts`, `prepare`, `workflow`, `finish` and `followup`, typed. Reuse a lump with other values in one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, testCommand: 'npm run test:unit' } }`. Agent settings never go here. |
| `agent` | `{ command, model, extraArgs, options }`: the agent `agent.prompt()` and `agent.session()` use, and the lump level of its call settings. Usually set by the template. [Agents](../author/agents.md). |
| `timeoutMillis` | Limit for the whole workflow (and `prepare`). Omitted: 2 hours. |
| `finishTimeoutMillis` | Limit for `finish`. Omitted: 5 minutes. |
| `baseBranch` | Exact execution branch. Omit to use the concrete discovery / primary branch. May be `({ effectiveDiscoveryBranch, contexts }) => string`. |
| `discoveryBranch` / `discoveryBranches` | Where a dedicated worker finds this lump. Mutually exclusive. Globs allowed. Ignored for `run` in shared mode. |
| `numberOfContextsPerBranch` | Default `1`. Raise it to group small diffs. |
| `maximumNumberOfConcurrentBranches` | Skip the run when that many `<branchPrefix><name>/*` branches (`lump/<name>/*` by default) on origin are still open; in `dedicated` mode `lumpcode run` exits with an error naming the cap and the open branches. A branch stops counting when every `LUMP: <name> - <context>` line it carries is already on a branch outside that prefix, or when its tip already is. [Day to day](../start/worker.md#day-to-day-on-your-laptop). |
| `maxParallelRuns` | Dedicated mode only. Positive integer: at most that many runs of this lump queued or running at once, whatever the worker's `maxParallelRun`. Unlike `maximumNumberOfConcurrentBranches`, a pushed branch waiting for review does not count, so with `maximumNumberOfConcurrentBranches: 2` and `maxParallelRuns: 1` the next run can start once the previous one has finished, while its branch waits for review. When it is reached, the worker plans nothing more for the lump and `lumpcode run` exits with an error naming the cap. Omitted: no per-lump limit. |
| `disabled` | Soft-skip on `run` and on the worker (exit 0). Boolean or function. |
| `keepHistory` | Write each call's prompt and output as YAML per context. Gitignored. |
| `writeTranscripts` | Worker clone only. Omit or `true` writes the transcript file. `false` skips it. Lump > local > project. |
| `verbose` | Extra engine logs. Also on with `lumpcode run --verbose`. |

There are **no** `setupWorkspaceFn` / `teardownWorkspaceFn` knobs and no branch-name field on a lump: the CLI generates git setup from `local.json` and `baseBranch`, and names work branches `lump/<lumpName>/<contextName>`, or `lump/<lumpName>/<run id>` when the branch carries several contexts. To change the `lump/` part for the whole project, set [`branchPrefix`](project.md#work-branch-prefix) in `project.json`. `lump-plan` prints the planned branch and the generated git commands.

```ts config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent }) {
    await agent.prompt(`Improve types in @${context.variables.FILE}.`)
  },
  agent: { command: 'claude-code' },
  discoveryBranches: ['dev', 'feature/*'],
  numberOfContextsPerBranch: 1,
  maximumNumberOfConcurrentBranches: 3,
  keepHistory: true,
  disabled: false,
})
```

### Commit message

Every context commit carries the marker line:

```text commit
LUMP: <lumpName> - <contextName>
```

The marker is not configurable, so `clean` and status stay aligned. Matched **anywhere in the full message**; `foo` does not match `foo-bar`.

By default the marker is the whole message. To write your own subject (Conventional Commits, a ticket prefix), return `commitMessage` from the workflow, or set `commitMessage` on the lump:

```ts
export default defineConfig({
  // ...
  commitMessage: ({ context }) => `feat(${context.variables.scope}): ${context.name}`,
  workflow: async ({ context }) => ({ commitMessage: `fix: ${context.name}` }), // wins over the lump's
})
```

The first non-blank one wins: the workflow's `commitMessage`, then the lump's (called after the workflow, with its normalized `result`; not called when the workflow threw, or for a `push: false` context in dedicated mode), then the bare marker. Lumpcode appends the marker as a git trailer, after a blank line or at the end of an existing trailer block, and never twice:

```text commit
feat(api): add-retry

LUMP: myLump - add-retry
```

In shared mode, `[c]` uses the message when a single context ran. To keep the marker through squashes and rebases: [Where "done" lives](../start/run.md#where-done-lives).

## Defaults from project / local

`maximumNumberOfConcurrentBranches`, `keepHistory`, `writeTranscripts`: **lump > local.json > project.json**. When the lump leaves `agent.command` out, local then project `command` fill it in; `lump-plan` shows the resolved agent. `verbose` is local-only (plus the CLI flag). A lump value of `false` or `0` is kept; only `undefined` inherits.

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

On a worker clone, each run writes the live feed to `.lumpcode/lumps/<lumpName>/transcripts/<discoveryBranch>/<runId>.log` (gitignored, beside `history/`). That file is gated on `writeTranscripts` (omit = on), not `keepHistory`. Read it with `lumpcode transcript`, not by opening the path by hand. `lumpcode run` also prints the feed in the terminal; a laptop `run` writes no transcript.

```yaml history/foo.yaml
- kind: prompt
  label: Add an explicit return type…
  command: claude-code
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

Typed configs: `defineConfig` from `lumpcode` infers `lumpVariables`, the context variables from `contexts`, and `agent.options` from `agent.command` (`defineConfig<V, RV, CV>` to set them). Signatures: [types](types.md).
