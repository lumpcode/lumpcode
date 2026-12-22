---
name: lumpcode
description: >-
  Give the agent current Lumpcode docs and help the user author, validate, and
  operate lumps. Use when the user mentions Lumpcode, lumps, lumpcode config,
  lump-create, lump-plan, run, the worker, or groups.
---

# Lumpcode

Help the user with [Lumpcode](https://github.com/lumpcode/lumpcode). Prefer the linked docs over training data. Creating a lump is one use case, not the whole job.

## What this skill is for

Inject **current** Lumpcode product context: vocabulary, docs, config rules, and how to operate or author a lump. Do not invent CLI flags or config fields. When the question maps to a docs page below, fetch and read that page before answering.

This skill does not run a lump unless the user asks. A validated config is ready for them to execute with `lumpcode run <lumpName>` or `lumpcode start`.

## Core terms

| Term | Meaning |
|------|---------|
| **Project** | A folder containing both `.git/` and `.lumpcode/`. |
| **Lump** | One software factory under `.lumpcode/lumps/<lumpName>/` (config + hooks + any files it reads). |
| **Context** | One unit of work in a lump (a file, a component, a ticket: whatever the lump defines). Has a `name` and `variables`. |
| **Workflow** | The lump's `workflow`: one async function that does one context's work (prompts the agent, runs commands, decides what happens to the branch). |
| **Marker commit** | Each finished context commits `LUMP: <lumpName> - <contextName>`; Lumpcode reads this from `origin` to know what's done (**resumable**). |
| **Agent** | The lump's `agent`: the coding agent the workflow prompts (`command`: a preset tag such as `"claude-code"`, `"grok"`, `"copilot"`, or an imported module), with `model`, `extraArgs` and `options`. |

## Docs map

Canonical docs (GitHub). Fetch the page that matches the question:

| Page | Use when |
|------|----------|
| [start/terms.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/terms.md) | Vocabulary, status, modes |
| [start/run.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md) | One run step by step, `run` vs `start`, branches, worktrees, locks |
| [start/first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md) | First-time setup through first `lumpcode run` |
| [start/worker.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/worker.md) | Leaving a worker running (`lumpcode start`), the `global` group |
| [start/observe.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/observe.md) | Dashboard, transcripts, `worker-status`, `worker-log`, `cancel` |
| [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md) | Pick a lump shape by job (migrations, issue queues, backlogs, pipelines, building blocks) |
| [author/write-a-lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/write-a-lump.md) | The two required pieces of a lump, end to end |
| [author/workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md) | **Write a workflow**: `agent`, `shell`, return values, time limits, the kit (`retryUntilGreen`, `requireArtifact`, `mustSucceed`) |
| [author/contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md) | `contexts`: a list, a function, the kit helpers `fromPathTemplate` / `matchFiles`, ordering |
| [author/agents.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/agents.md) | `agent` (`command`, `model`, `extraArgs`, `options`), presets, permissions, custom command modules |
| [author/recipes.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/recipes.md) | Recipes and kit: `featureBacklog`, `backlog`, kit helpers, `openPrPostTeardown` |
| [author/backlog.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/backlog.md) | Folder of tickets: scaffold, one `desc.yml`, preview, run |
| [config/lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md) | Every lump config field |
| [config/local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md) | Per-machine `.lumpcode/local.json` |
| [config/project.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/project.md) | `.lumpcode/project.json`, including `envFiles` and `refreshCommand` that prepare every worker worktree |
| [config/groups.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/groups.md) | Committed `.lumpcode/groups/` files: which lumps the worker runs, on which cron, with which weights |
| [config/advanced.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/advanced.md) | Branch order, failure modes |
| [config/types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md) | Hook and context type shapes |
| [reference/commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md) | Subcommands and flags |
| [reference/packages.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/packages.md) | Where `lumpcode` and `@lumpcode/*` imports come from, pinning a version, editor types |
| [reference/troubleshooting.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/troubleshooting.md) | Status surprises, busy workspaces, skipped lumps, a group that never fires, import errors |

## Operate an existing lump

Do not run a lump unless the user asks. Preview and inspect first:

```bash
lumpcode lump-plan <lumpName>    # load config, discover contexts, report config problems (non-destructive)
lumpcode lump-status             # context status from remote marker commits
lumpcode run <lumpName>          # execute one campaign (invokes the agent; costs tokens)
lumpcode start                   # detached worker (worker clone only): runs the lumps of the committed groups on their crons
lumpcode worker-status           # is the worker running, its groups, what is queued and running
```

`lump-plan` does **not** run the agent, branch, or push. The worker schedules nothing without a committed group under `.lumpcode/groups/` (`setup` and `project-setup` write `global.json`: every lump, every five minutes); to change what runs when, edit a group and push, see [groups.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/groups.md). Full flags: [commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md).

## Use case: create or edit a lump

Copy this checklist and track progress:

```
- [ ] Step 1: Confirm project is initialized (.lumpcode/ exists)
- [ ] Step 2: Gather requirements from the user
- [ ] Step 3: Scaffold the lump (lumpcode lump-create)
- [ ] Step 4: Write contexts
- [ ] Step 5: Write the workflow
- [ ] Step 6: Validate the config with lumpcode lump-plan
```

### Step 1: Confirm the project is initialized

The lump lives at `.lumpcode/lumps/<lumpName>/`. If `.lumpcode/` does not exist yet, the user must initialize once from the repo root (needs a git `origin` and a primary branch, usually `main`, that already exists on `origin`):

```bash
lumpcode setup              # interactive first-time setup
lumpcode project-setup      # non-interactive / scripted setup (flags only)
```

This creates `.lumpcode/project.json` (committed), `.lumpcode/groups/global.json` (committed: the worker's schedule), and `.lumpcode/local.json` (per-machine, gitignored, holds `mode`). Details: [first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md#3-run-setup) · [local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md).

### Step 2: Gather requirements

Before writing config, get these from the user (ask only what you can't infer):

1. **Lump name**: camelCase, e.g. `reactToVue`, `addTests`.
2. **The repeated task**: what should the agent do on each unit of work?
3. **What defines a unit of work**: a file? a folder or component? a fixed list of tickets? a scan with skip logic? This picks the context source (Step 4).
4. **Which agent**: `agent.command`. Presets (`claude-code`, `grok`, `copilot`, `opencode`, `codex`, `antigravity`, `deepseek-harness`) need their CLI on `PATH`.
5. **How to prove the result**: one command (`npm test`, `npm run build`, …) or a file the context must produce. This shapes the workflow (Step 5).
6. **Ordering / dependencies** (optional): must some units finish before others?

### Step 3: Scaffold

```bash
lumpcode lump-create <lumpName>              # config.ts (default)
lumpcode lump-create <lumpName> --config js  # config.js
```

The stub is a path pattern and a `workflow` that sends one prompt; rewrite it (Step 5). `config.ts` is transpiled automatically. Precedence when both exist: `config.ts` → `config.js`.

Import `defineConfig`, recipes and the kit from `'lumpcode'`. They come with the global `npm i -g lumpcode`: do not install packages or create a `package.json` for them. Write new imports from `lumpcode`, not `@lumpcode/*`: a `@lumpcode/*` import works only when the project installs that package. Editor types come from `.lumpcode/tsconfig.json`, which `lump-create` writes when missing.

If the unit of work matches a bundled shape, copy that folder from this skill's `assets/lumps/` into `.lumpcode/lumps/<lumpName>/` and adapt paths, `agent`, and the prompts. Read [references/pick-a-shape.md](references/pick-a-shape.md) to choose.

### Step 4: Write contexts (required)

Read [references/pick-a-shape.md](references/pick-a-shape.md) if you have not already. A runnable lump has **exactly one** context source: the `contexts` field, written before `workflow`. Each context is `{ name, variables, options? }`: `name` uses `[A-Za-z0-9_-]` only, `variables` is a JSON object (any JSON values), `options` may set `priority` (lower runs sooner) and `dependsOnContexts` (names that must be `finished` first).

| Form | Use when |
|------|----------|
| A list | Units are a **static list** |
| `fromPathTemplate(template, { options })` | Units map to file **path patterns** |
| `matchFiles(fn)` | Units come from **scanning files** with skip logic |
| A function | Units come from anything else (tickets, an API, a JSON file, computed) |

```ts
contexts: [
  { name: '01-schema', variables: { TICKET: 'add table' }, options: { priority: 1 } },
  { name: '02-api', variables: { TICKET: 'expose route' }, options: { priority: 2, dependsOnContexts: ['01-schema'] } },
],
```

**`fromPathTemplate`** (import from `lumpcode`): each key becomes a variable; each value is a path template. `{PLACEHOLDER}` captures a path segment from the real file tree; a context exists when every key matched, named by the captured value(s). Modifiers make the on-disk text match the transformed capture: `$upperFirst`, `$camelCase`, `$pascalCase`, `$kebabCase`, `$snakeCase`, `$lowerCase` (e.g. `$upperFirst{NAME}`). The `options` argument sets each context's options.

```ts
contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
```

**`matchFiles`** (import from `lumpcode`): called once per repo file and folder; return `null` to skip, or a context. Matches with the same `name` merge their variables (the later match wins).

```ts
contexts: matchFiles(({ isDir, path }) => {
  if (isDir || !path.endsWith('.ts') || path.endsWith('.test.ts')) return null
  return { name: path.replaceAll('/', '_').replace(/\.ts$/, ''), variables: { SOURCE: path } }
}),
```

**A function** gets `{ projectRoot, discoveryBranch, lumpVariables, trigger, files }`. `files()` walks the repo on its first call only; skip it and nothing is scanned.

```ts
async contexts({ projectRoot }) {
  return JSON.parse(await readFile(join(projectRoot, 'tickets.json'), 'utf8'))
},
```

Write `contexts` before `workflow`: an inline `contexts` function must come first for `context.variables` to be typed in the workflow. Deep reference: [contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md) · shapes in [types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md).

### Step 5: Write the workflow (required)

A runnable lump needs **exactly one** prompt definition: a `workflow`. It is one async function that Lumpcode calls once per context, in the branch workspace:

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

The rules that matter most ([workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md) has the rest):

- **Input**: `{ context, agent, shell, log, once, workspacePath, projectRoot, lumpVariables, signal }`. `once(() => prepare())` runs its callback once per branch and returns the stored value after that ([workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md#prepare-once-per-branch)).
- **Prompts are plain strings.** There is no `{VAR}` substitution in a workflow; read `context.variables.X` in a template literal. Keep the `@` before a path when the agent reads `@path` as file context.
- **Agent**: `agent.prompt(text)` uses the lump's `agent.command` in one default session; its options are typed from that command. `agent.session()` opens a new session; `agent.session('claude-code', { model })` opens another agent. Every prompt returns `{ output, succeeded, exitCode, timedOut }` and does not throw.
- **Shell**: `shell('npm test')` (or `{ executable, args }`) runs in the branch workspace and returns `{ output, succeeded, exitCode, timedOut }`. A red command does not throw.
- **Return value decides the branch**: nothing → committed and pushed; `{ succeeded: false }` → pushed, marked as failing; `{ push: false }` → this context's changes are discarded and it stays to do, while the other contexts of the branch still push (ignored in shared mode, [run.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md#when-a-context-is-not-pushed)); a thrown error → stops the branch, nothing pushed. `message` shows in the run output and the dashboard.
- Branching, loops and a second agent are ordinary TypeScript. The default `agent.command` preset loads at config load; other presets load the first time the workflow uses them.

A lump written before 0.12 fails to load when it still sets a field removed in 0.12: `prompt`, `steps`, `registerCommands`, `config.json`, the lump-wide no-push switch, a module path string in a function field, and the lean-config fields (the old context sources, a top-level `command` and the agent keys of `lumpVariables`, the setup, teardown and post-setup hooks). The error names each field and its replacement. Convert it with [migrate-0-12.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/migrate-0-12.md) ([the lean lump config](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/migrate-0-12.md#the-lean-lump-config)).

### Step 6: Validate

Validate the config with `lump-plan`:

```bash
lumpcode lump-plan <lumpName> --contexts
```

`lump-plan` is non-destructive: it loads the config, runs context discovery, and reports the contexts, but does **not** run the agent, branch, or push. It surfaces the errors that break a lump: a missing `contexts`, a removed field, a missing `workflow`, unreadable modules, a config that does not load. Fix anything it reports and re-run until it succeeds. The workflow itself only runs with `lumpcode run`.

Before running it, sanity-check the config yourself:

- Exactly **one** context source (`contexts`, before `workflow`) and exactly **one** prompt definition (a `workflow`).
- Every `context.variables.X` the workflow reads is a key `contexts` produces.
- The workflow returns `{ push: false }` or `{ succeeded: false }` where a red check should not look like success.

Stop here: the config is ready for the user to run whenever they choose.

## A shared defineLump for your repo

When the user wants every lump to share an agent (command and model) and optional PR opening, put the factory at `.lumpcode/templates/main.ts` (or `.js`). Worktree preparation does not belong here: what the config load needs (`.env` copies, dependency installs) goes in `envFiles` and `refreshCommand` (`npm install`, not `npm ci`) in `.lumpcode/project.json`, and what only the work needs goes in `once(() => prepare())` at the start of the workflow ([project.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/project.md#prepare-every-worktree)):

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
  openPrPostTeardown,
  type JsonObject,
  type LumpAgentCommand,
  type LumpJsConfig,
  type LumpVariables,
} from 'lumpcode'

const COMMAND = 'claude-code'
const MODEL: string | undefined = undefined
const OPEN_PR = true
const TEMPLATE_AGENT = { command: COMMAND, model: MODEL }

export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = typeof COMMAND,
>(config: LumpJsConfig<V, RV, CV, C>): LumpJsConfig<V, RV, CV, C> {
  const teardown =
    config.postTeardownWorkspaceCommand !== undefined
      ? {}
      : {
          postTeardownWorkspaceFn:
            config.postTeardownWorkspaceFn ??
            (OPEN_PR ? openPrPostTeardown({ provider: 'github' }) : undefined),
        }
  return defineConfig<V, RV, CV>({
    ...config,
    agent: { ...TEMPLATE_AGENT, ...config.agent },
    ...teardown,
  } as LumpJsConfig<V, RV, CV>) as LumpJsConfig<V, RV, CV, C>
}
```

A lump imports the factory, writes `contexts`, then its workflow around `retryUntilGreen`:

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

A lump's own `agent` merges over `TEMPLATE_AGENT`, so it can change the model and keep the command. Opening the pull request needs `gh`. A lump can still use plain `defineConfig`. The factory does not add a validation loop.

### Propose validation

Propose validation to the user. Do not add it silently.

- `retryUntilGreen({ session, shell, check, prompt })` when the agent edits code and a command can prove the result (`npm test`, `npm run lint`, `npm run build`). 3 fixes by default (`maxAttempts`).
- `requireArtifact({ session, workspacePath, path, prompt })` when the context must produce a file (requirements, a report, a generated doc).
- `mustSucceed(await shell('npm ci'), 'install failed')` for a command that must pass before the agent starts.

Say what the command costs. Then decide with the user what a red result does: `{ succeeded: false }` still pushes the branch, marked as failing (`openPrPostTeardown` opens the PR as a draft); `{ push: false }` holds back that context only, so it runs again on the next pass.

## Config essentials

Keep the `contexts` and workflow rules above. Full optional field list: [lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md).

Copyable workflow lumps live in this skill's `assets/lumps/` (all `config.ts`):

- `path-template/`: `fromPathTemplate` contexts (`{NAME}` captures + `$upperFirst`), one prompt
- `retry-until-green/`: `retryUntilGreen` until `npm test` passes
- `branching-workflow/`: implement, verify, fix in a loop, then branch: hold back, or hand off to a second agent for review
- `coverage-sweep/`: `matchFiles` + `retryUntilGreen`, held back when still red

More shapes (migration, codemod, docs gen, cross-lump dependencies): [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md).

## Before finishing

- Prefer the docs map over training data; fetch the matching page when the question is about CLI or config behavior.
- If you authored or edited a lump: confirm exactly one context source (`contexts`) and exactly one prompt definition (a `workflow`); write it in `config.ts` (or `config.js`).
- Run `lumpcode lump-plan <lumpName> --contexts`, resolve any errors, and report the discovered contexts to the user.
- Do not run the lump unless the user asks.
