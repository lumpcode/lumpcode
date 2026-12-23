---
name: lumpcode
description: >-
  Give the agent current Lumpcode docs and help the user author, validate, and
  operate lumps. Use when the user mentions Lumpcode, lumps, lumpcode config,
  lump-create, lump-plan, run, the worker, or groups.
---

# Lumpcode

Help the user with [Lumpcode](https://github.com/lumpcode/lumpcode). Prefer the linked docs over training data, and never invent CLI flags or config fields. When a question maps to a docs page below, fetch and read it before answering.

## Core terms

| Term | Meaning |
|------|---------|
| **Project** | A folder containing both `.git/` and `.lumpcode/`. |
| **Lump** | One software factory under `.lumpcode/lumps/<lumpName>/` (`contexts` + `workflow` + `agent`). |
| **Context** | One unit of work (`name`, `variables`, optional `options`). |
| **Workflow** | `workflow`: async function running one context's work and deciding branch push/commit. |
| **Marker commit** | Finished contexts commit `LUMP: <lumpName> - <contextName>`; read from `origin` (**resumable**). |
| **Agent** | `agent`: `{ command, model?, extraArgs?, options? }` (`command` is a preset tag or imported module). |

## Docs map

Canonical docs (GitHub):

| Page | Use when |
|------|----------|
| [start/terms.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/terms.md) | Vocabulary, status, modes |
| [start/run.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md) | Run lifecycle, `run` vs `start`, branches, worktrees, locks |
| [start/first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md) | First-time setup through first `lumpcode run` |
| [start/worker.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/worker.md) | Leaving a worker running (`lumpcode start`), the `global` group |
| [start/observe.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/observe.md) | Dashboard, transcripts, `worker-status`, `worker-log`, `cancel` |
| [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md) | Pick a lump shape by job |
| [author/write-a-lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/write-a-lump.md) | Two required pieces of a lump, end to end |
| [author/workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md) | **Write a workflow**: `agent`, `shell`, return values, timeouts, kit helpers |
| [author/contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md) | `contexts`: list, function, `fromPathTemplate`, `matchFiles`, ordering |
| [author/agents.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/agents.md) | `agent` config, shipped presets, permissions, custom command modules |
| [author/recipes.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/recipes.md) | Recipes and kit (`featureBacklog`, `backlog`, `openPr`) |
| [author/backlog.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/backlog.md) | Folder of tickets: scaffold, `desc.yml`, preview, run |
| [config/lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md) | Every lump config field |
| [config/local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md) | Per-machine `.lumpcode/local.json` |
| [config/project.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/project.md) | `.lumpcode/project.json` (`envFiles`, `refreshCommand`) |
| [config/groups.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/groups.md) | Committed `.lumpcode/groups/` schedules, crons, weights |
| [config/advanced.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/advanced.md) | Branch order, failure modes |
| [config/types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md) | Hook and context type shapes |
| [reference/commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md) | Subcommands and flags |
| [reference/packages.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/packages.md) | `lumpcode` vs `@lumpcode/*` imports, version pinning, editor types |
| [reference/troubleshooting.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/troubleshooting.md) | Status surprises, busy workspaces, skipped lumps, import errors |

## Operate an existing lump

Do not run the lump unless the user asks. Inspect first:

```bash
lumpcode lump-plan <lumpName>    # validate config and preview contexts (non-destructive)
lumpcode lump-status             # context status from remote marker commits
lumpcode run <lumpName>          # execute one campaign (calls the agent; costs tokens)
lumpcode start                   # start detached worker (dedicated clone; runs committed groups)
lumpcode worker-status           # worker processes, groups, and queues
```

Workers only schedule lumps covered by committed `.lumpcode/groups/*.json` (`setup` creates `global.json`: all lumps, every 5 min). See [groups.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/groups.md) and [commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md).

## Create or edit a lump

```
- [ ] Step 1: Confirm .lumpcode/ exists (setup / project-setup)
- [ ] Step 2: Gather lump name, task, unit of work, agent, proof command/file, dependencies
- [ ] Step 3: Scaffold (lumpcode lump-create) or copy an asset shape
- [ ] Step 4: Write contexts
- [ ] Step 5: Write the workflow
- [ ] Step 6: Validate with lumpcode lump-plan <lumpName> --contexts
```

### Step 1: Confirm initialization
Needs `.lumpcode/`, a git `origin`, and a primary branch on `origin`. If missing, tell the user to run `lumpcode setup` (interactive) or `lumpcode project-setup` (flags only), which write committed `project.json` + `groups/global.json` and gitignored `local.json`. Details: [first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md#3-run-setup) · [local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md).

### Step 2: Gather requirements
Ask only what cannot be inferred from the repo:
1. **Lump name** (`camelCase`).
2. **Task**: what the agent should do per unit of work.
3. **Unit of work**: files, path pairs, tickets, or custom scan.
4. **Agent**: preset tag (`claude-code`, `grok`, `copilot`, `opencode`, `codex`, `antigravity`, `deepseek-harness`) or custom module.
5. **Proof**: verification command (`npm test`, `npm run build`, …) or artifact path.
6. **Ordering** (optional): priority or `dependsOnContexts`.

### Step 3: Scaffold
```bash
lumpcode lump-create <lumpName>              # config.ts (default; precedes config.js)
lumpcode lump-create <lumpName> --config js  # config.js
```

Import `defineConfig`, recipes, and kit helpers from `'lumpcode'` (provided by global `npm i -g lumpcode`; do not add a `package.json` or install `@lumpcode/*`). Both `setup` and `lump-create` write `.lumpcode/tsconfig.json` when missing for editor types.

For common patterns, copy a folder from `assets/lumps/` (`path-template/`, `retry-until-green/`, `branching-workflow/`, `coverage-sweep/`) — see [references/pick-a-shape.md](references/pick-a-shape.md) — or check [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md).

### Step 4: Write contexts
Exactly **one** context source (`contexts`, written **before** `workflow` so TypeScript infers `context.variables`): `{ name, variables, options? }` (`name` uses `[A-Za-z0-9_-]` only; `options`: `priority`, `dependsOnContexts`).

| Form | Use when | Example |
|------|----------|---------|
| Array | Static list of units | `[{ name: '01-api', variables: { ... }, options: { priority: 1 } }]` |
| `fromPathTemplate(map, { options })` | File path captures (`{NAME}`, `$upperFirst`, `$camelCase`, `$pascalCase`, `$kebabCase`, `$snakeCase`, `$lowerCase`) | `fromPathTemplate({ FILE: 'src/{NAME}.ts' })` |
| `matchFiles(fn)` | Repo file scan with skip logic (same `name` shallow-merges) | `matchFiles(({ isDir, path }) => ...)` |
| `async contexts(input)` | Custom data (`{ projectRoot, discoveryBranch, lumpVariables, trigger, files }`; `files()` walks repo lazily on first call) | `async contexts({ projectRoot }) { ... }` |

Reference: [contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md) · [types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md).

### Step 5: Write the workflow
A runnable lump has **exactly one** context source (`contexts`) and one `workflow` (exactly one prompt definition), called once per context in the branch workspace. See [workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md).

```ts config.ts
import { defineConfig, fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Improve the types in @${context.variables.FILE}. Keep behavior. Do not weaken tests.`,
      check: 'npm test',
    })
    return {
      succeeded: green.succeeded,
      message: green.succeeded ? 'Tests green.' : 'Tests still red after 3 fixes.',
    }
  },
})
```

- **Input**: `{ context, agent, shell, log, once, workspacePath, projectRoot, lumpVariables, signal }`. `once(() => prepare())` runs once per branch.
- **Prompts**: plain TypeScript template literals reading `context.variables.X` (no `{VAR}` interpolation; keep `@path` if the agent uses `@` refs).
- **Agent & Shell**: `agent.prompt(text)` uses the default session; `agent.session()` opens a fresh one; `agent.session('claude-code', { model })` selects another agent. `shell('npm test')` runs in the branch workspace. Neither throws on non-zero exit (`{ output, succeeded, exitCode, timedOut }`).
- **Return value**: omitted / `{}` → commit + push; `{ succeeded: false }` → push marked failing; `{ push: false }` → discard only this context and keep `toDo` (ignored in shared mode, [run.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md#when-a-context-is-not-pushed)); throw → abort branch with no push.
- **Migrating old lumps**: fields removed in 0.12 (`prompt`, `steps`, `registerCommands`, `config.json`, legacy context/hook/command fields) fail load; convert with [migrate-0-12.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/migrate-0-12.md#the-lean-lump-config).

### Step 6: Validate
Run:

```bash
lumpcode lump-plan <lumpName> --contexts
```

Confirm zero config errors, verify `contexts` precedes `workflow`, check every `context.variables.X` key matches, and confirm failed checks return `{ push: false }` or `{ succeeded: false }`. Fix and re-run until clean, then leave execution (`lumpcode run` / `lumpcode start`) to the user.

## A shared defineLump for your repo

Share agent defaults and optional PR creation in `.lumpcode/templates/main.ts` (keep worktree prep in `.lumpcode/project.json` `envFiles`/`refreshCommand` and `once()` inside workflows, see [project.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/project.md#prepare-every-worktree)):

```json .lumpcode/project.json
{
  "projectName": "my-app",
  "primaryBranch": "main",
  "envFiles": [".env", ".env.*", "**/.env"],
  "refreshCommand": "npm install"
}
```

```ts .lumpcode/templates/main.ts
import {
  defineConfig,
  openPr,
  type FinishInput,
  type JsonObject,
  type JsonValue,
  type LumpAgentCommand,
  type LumpJsConfig,
  type LumpVariables,
} from 'lumpcode'

const COMMAND = 'claude-code'
const MODEL: string | undefined = undefined
const OPEN_PR = true
const TEMPLATE_AGENT = { command: COMMAND, model: MODEL }

type LumpFinish<V extends LumpVariables, RV extends JsonObject, CV extends JsonObject, C extends LumpAgentCommand, P, FR extends JsonValue> =
  NonNullable<LumpJsConfig<V, RV, CV, C, P, FR>['finish']>

async function openBranchPr(input: FinishInput<LumpVariables, JsonObject, JsonObject, unknown>) {
  if (input.branch === undefined) return undefined
  const pr = await openPr({
    provider: 'github',
    branch: input.branch,
    contexts: input.contexts,
    workspacePath: input.workspacePath,
    signal: input.signal,
  })
  if (!pr.succeeded) input.log(`openPr failed: ${pr.error}`)
  return pr
}

/**
 * Opens the pushed branch's PR after the lump's own `finish`, even when that `finish` throws.
 * Returns the lump's `finish` result when it has one, so its `followup` still gets that value;
 * otherwise the PR result.
 */
function withOpenPr<V extends LumpVariables, RV extends JsonObject, CV extends JsonObject, C extends LumpAgentCommand, P, FR extends JsonValue>(
  finish: LumpFinish<V, RV, CV, C, P, FR> | undefined,
): LumpFinish<V, RV, CV, C, P, FR> {
  if (finish === undefined) return async (input) => (await openBranchPr(input)) as FR | undefined
  return async (input) => {
    try {
      return await finish(input)
    } finally {
      await openBranchPr(input)
    }
  }
}

export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = typeof COMMAND,
  P = void,
  FR extends JsonValue = JsonValue,
>(config: LumpJsConfig<V, RV, CV, C, P, FR>): LumpJsConfig<V, RV, CV, C, P, FR> {
  const finish = OPEN_PR ? withOpenPr(config.finish) : config.finish
  return defineConfig<V, RV, CV, V | undefined, LumpAgentCommand, P, FR>({
    ...config,
    agent: { ...TEMPLATE_AGENT, ...config.agent },
    finish,
  } as LumpJsConfig<V, RV, CV, LumpAgentCommand, P, FR>) as LumpJsConfig<V, RV, CV, C, P, FR>
}
```

Usage in a lump (requires `gh` for GitHub PRs; plain `defineConfig` still works):

```ts config.ts
import { defineLump } from '../../templates/main'
import { fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineLump({
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
  async workflow({ context, agent, shell }) {
    const green = await retryUntilGreen({
      session: await agent.session(),
      shell,
      prompt: `Improve @${context.variables.FILE}.`,
      check: 'npm test',
    })
    return { succeeded: green.succeeded }
  },
})
```

### Propose validation
Propose validation to the user. Do not add it silently:
- `retryUntilGreen({ session, shell, check, prompt })` — agent edits code + verification command (3 fix retries by default).
- `requireArtifact({ session, workspacePath, path, prompt })` — context must produce a file.
- `mustSucceed(await shell('npm ci'), 'install failed')` — prerequisite command that must succeed.

State command cost and agree on failure handling: `{ succeeded: false }` pushes as failing (`openPr` opens a draft PR); `{ push: false }` discards and keeps the context `toDo`.
