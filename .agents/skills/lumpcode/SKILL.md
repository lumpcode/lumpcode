---
name: lumpcode
description: >-
  Give the agent current Lumpcode docs and help the user author, validate, and
  operate lumps. Use when the user mentions Lumpcode, lumps, lumpcode config,
  lump-create, lump-plan, run, or the daemon.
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
| **Command** | The coding agent the workflow prompts (a preset tag such as `"cursor"`, `"claude-code"`, `"copilot"`, or a custom module). |

## Docs map

Canonical docs (GitHub). Fetch the page that matches the question:

| Page | Use when |
|------|----------|
| [start/terms.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/terms.md) | Vocabulary, status, modes |
| [start/run.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md) | One run step by step, `run` vs `start`, branches, worktrees, locks |
| [start/first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md) | First-time setup through first `lumpcode run` |
| [start/worker.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/worker.md) | Leaving a worker running (`lumpcode start`) |
| [start/observe.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/observe.md) | Dashboard, transcripts, daemon logs, status |
| [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md) | Pick a lump shape by job (migrations, issue queues, backlogs, pipelines, building blocks) |
| [author/write-a-lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/write-a-lump.md) | The two required pieces of a lump, end to end |
| [author/workflows.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md) | **Write a workflow**: `agent`, `shell`, return values, time limits, the kit (`retryUntilGreen`, `requireArtifact`, `mustSucceed`) |
| [author/contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md) | `contextListJson`, `getContextListFn`, `contextMatchFn`, ordering |
| [author/agents.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/agents.md) | Presets, `model`, permissions, custom command modules |
| [author/recipes.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/recipes.md) | Recipes and kit: `featureBacklog`, `backlog`, kit helpers, `openPrPostTeardown` |
| [author/backlog.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/backlog.md) | Folder of tickets: scaffold, one `desc.yml`, preview, run |
| [author/steps.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/steps.md) | **Deprecated** (removed in 0.12): `prompt`, `steps`, `{VAR}` templates, `retryUntilGreenSteps`. Only to read or convert an existing lump |
| [config/lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md) | Every lump config field |
| [config/local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md) | Per-machine `.lumpcode/local.json` |
| [config/project.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/project.md) | `.lumpcode/project.json` |
| [config/daemons.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/daemons.md) | Committed `.lumpcode/daemons/` files |
| [config/advanced.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/advanced.md) | Hook order, `contextRunState`, failure modes |
| [config/types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md) | Hook and context type shapes |
| [reference/commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md) | Subcommands and flags |
| [reference/packages.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/packages.md) | Where `lumpcode` and `@lumpcode/*` imports come from, pinning a version, editor types |
| [reference/troubleshooting.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/troubleshooting.md) | Status surprises, busy workspaces, skipped lumps, import errors |

## Operate an existing lump

Do not run a lump unless the user asks. Preview and inspect first:

```bash
lumpcode lump-plan <lumpName>    # load config, discover contexts, report config problems (non-destructive)
lumpcode lump-status             # context status from remote marker commits
lumpcode run <lumpName>          # execute one campaign (invokes the agent; costs tokens)
lumpcode start                   # detached daemon; ticks lumps on a cron
```

`lump-plan` does **not** run the agent, branch, or push. Full flags: [commands.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md).

## Use case: create or edit a lump

Copy this checklist and track progress:

```
- [ ] Step 1: Confirm project is initialized (.lumpcode/ exists)
- [ ] Step 2: Gather requirements from the user
- [ ] Step 3: Scaffold the lump (lumpcode lump-create)
- [ ] Step 4: Choose ONE context source
- [ ] Step 5: Write the workflow
- [ ] Step 6: Validate the config with lumpcode lump-plan
```

### Step 1: Confirm the project is initialized

The lump lives at `.lumpcode/lumps/<lumpName>/`. If `.lumpcode/` does not exist yet, the user must initialize once from the repo root (needs a git `origin` and a primary branch, usually `main`, that already exists on `origin`):

```bash
lumpcode project-setup
```

This creates `.lumpcode/project.json` (committed) and `.lumpcode/local.json` (per-machine, gitignored, holds `mode` + `primaryBranch`). Details: [first-pr.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md#3-run-setup) · [local.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/local.md).

### Step 2: Gather requirements

Before writing config, get these from the user (ask only what you can't infer):

1. **Lump name**: camelCase, e.g. `reactToVue`, `addTests`.
2. **The repeated task**: what should the agent do on each unit of work?
3. **What defines a unit of work**: a file? a folder or component? a fixed list of tickets? a scan with skip logic? This picks the context source (Step 4).
4. **Which agent**: the `command`. Presets (`cursor`, `claude-code`, `copilot`, `opencode`, `codex`) need their CLI on `PATH`.
5. **How to prove the result**: one command (`npm test`, `npm run build`, …) or a file the context must produce. This shapes the workflow (Step 5).
6. **Ordering / dependencies** (optional): must some units finish before others?

### Step 3: Scaffold

```bash
lumpcode lump-create <lumpName>              # config.ts (default)
lumpcode lump-create <lumpName> --config js  # config.js
```

The stub is a path pattern and a `workflow` that sends one prompt; rewrite it (Step 5). `config.ts` is transpiled automatically. Precedence when several exist: `config.ts` → `config.js` → `config.json`. `config.json` cannot hold a workflow and is deprecated (removed in 0.12); do not create one.

Import `defineConfig`, recipes and the kit from `'lumpcode'`. They come with the global `npm i -g lumpcode`: do not install packages or create a `package.json` for them. Write new imports from `lumpcode`, not `@lumpcode/*`: a `@lumpcode/*` import works only when the project installs that package. Editor types come from `.lumpcode/tsconfig.json`, which `lump-create` writes when missing.

If the unit of work matches a bundled shape, copy that folder from this skill's `assets/lumps/` into `.lumpcode/lumps/<lumpName>/` and adapt paths, `command`, and the prompts. Read [references/pick-a-shape.md](references/pick-a-shape.md) to choose.

### Step 4: Choose ONE context source (required)

Read [references/pick-a-shape.md](references/pick-a-shape.md) if you have not already. A runnable lump needs **exactly one** context source:

| Field | Use when | Form |
|-------|----------|------|
| `contextListJson` | Units are a **static list**, or map to file **path patterns** | Inline `ContextList` array, path-template object, or path to a JSON file of either |
| `getContextListFn` | Units come from a **custom list** (tickets, an API, computed) | Inline function, or a string path to a module |
| `contextMatchFn` | Units come from **scanning files** with skip logic | Inline function, or a string path to a module |

**`contextListJson`**: a static `ContextList` (`[{ name, variables, options? }]`) returned as written, or a path-template object. For templates, each key becomes a variable; each value is a path template. `{PLACEHOLDER}` captures a path segment from the real file tree; the context is created once per real match. The context **name** is the captured value(s). Naming-convention modifiers: `$upperFirst`, `$camel`, `$kebab`, `$snake`, `$lower`, `$pascal` (e.g. `$upperFirst{NAME}` requires the on-disk text to equal `UpperFirst(NAME)`). A template value with no placeholder fails; use a `ContextList`. `[]` and `{}` are empty plans.

```ts
contextListJson: [{ name: 'README', variables: { FILE: 'README.md' } }],
```

```ts
contextListJson: { FILE: 'src/{NAME}.ts' },
```

**`getContextListFn`**: returns an array of `{ name, variables, options? }`. `options` may set `priority` (lower runs sooner) and `dependsOnContexts` (names that must be `finished` first).

```ts
getContextListFn() {
  return [
    { name: '01-schema', variables: { TICKET: 'add table' }, options: { priority: 1 } },
    { name: '02-api', variables: { TICKET: 'expose route' }, options: { priority: 2, dependsOnContexts: ['01-schema'] } },
  ]
},
```

**`contextMatchFn`**: called once per scanned path; return `null` to skip, or `{ contextName, filePathVariableName }` to include (matches sharing a `contextName` merge).

```ts
contextMatchFn({ codeBasePath }) {
  const { isDir, path } = codeBasePath
  if (isDir || !path.endsWith('.ts') || path.endsWith('.test.ts')) return null
  if (fs.existsSync(path.replace(/\.ts$/, '.test.ts'))) return null
  return { contextName: path.replaceAll('/', '_'), filePathVariableName: 'SOURCE' }
},
```

Deep reference: [contexts.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md#path-patterns-contextlistjson) · shapes in [types.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/types.md).

### Step 5: Write the workflow (required)

A runnable lump needs **exactly one** prompt definition: a `workflow`. It is one async function that Lumpcode calls once per context, in the branch workspace:

```ts config.ts
import { defineConfig, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { FILE: 'src/{NAME}.ts' },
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

- **Input**: `{ context, agent, shell, log, workspacePath, projectRoot, lumpVariables, signal }`.
- **Prompts are plain strings.** There is no `{VAR}` substitution in a workflow; read `context.variables.X` in a template literal. Keep the `@` before a path when the agent reads `@path` as file context.
- **Agent**: `agent.prompt(text)` uses the lump's `command` in one default session. `agent.session()` opens a new session; `agent.session('claude-code', { model })` opens another agent. Every prompt returns `{ output, succeeded, exitCode, timedOut }` and does not throw.
- **Shell**: `shell('npm test')` (or `{ executable, args }`) runs in the branch workspace and returns `{ output, succeeded, exitCode, timedOut }`. A red command does not throw.
- **Return value decides the branch**: nothing → committed and pushed; `{ succeeded: false }` → pushed, marked as failing; `{ push: false }` → not pushed, the context stays to do; a thrown error → same as `push: false`. `message` shows in the run output and the dashboard.
- Branching, loops and a second agent are ordinary TypeScript. A workflow needs no `registerCommands`.

**Existing lumps may use `prompt` or `steps`** (deprecated in 0.11, removed in 0.12). Read [steps.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/steps.md) to understand one, and prefer converting it to a workflow: each prompt step becomes an `await session.prompt(...)`, `{VAR}` becomes `${context.variables.VAR}`, a `commandFn` becomes `await shell(...)`, `postCommandExecFn` branching becomes an `if`, and `retryUntilGreenSteps` becomes `retryUntilGreen`. Do not mix: `workflow` cannot sit beside `prompt` or `steps`.

### Step 6: Validate

Validate the config with `lump-plan`:

```bash
lumpcode lump-plan <lumpName> --contexts
```

`lump-plan` is non-destructive: it loads the config, runs context discovery, and reports `run: workflow` with the contexts, but does **not** run the agent, branch, or push. It surfaces the errors that break a lump: more than one (or no) context source, a `workflow` beside `prompt` / `steps`, unreadable modules, a config that does not load. Fix anything it reports and re-run until it succeeds. The workflow itself only runs with `lumpcode run`.

Before running it, sanity-check the config yourself:

- Exactly **one** context source (`contextListJson` / `getContextListFn` / `contextMatchFn`) and exactly **one** prompt definition (a `workflow`; or, in an old lump, `prompt` / `steps`).
- Every `context.variables.X` the workflow reads is a key the context source produces.
- The workflow returns `{ push: false }` or `{ succeeded: false }` where a red check should not look like success.

Stop here: the config is ready for the user to run whenever they choose.

## A shared defineLump for your repo

When the user wants every lump to share a command, a model, worktree preparation, and optional PR opening, put the factory at `.lumpcode/templates/main.ts` (or `.js`).

```ts config.ts
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  defineConfig,
  openPrPostTeardown,
  type LumpJsConfig,
  type LumpVariables,
  type PostSetupWorkspaceFn,
  type StepVariables,
} from 'lumpcode'

const COMMAND = 'cursor'
const MODEL: string | undefined = undefined
const INSTALL_COMMAND: string = 'npm ci'
const OPEN_PR = true

function copyEnvFiles(projectRoot: string, workspacePath: string): void {
  const skip = new Set(['node_modules', '.git', '.worktrees', '.lumpcode'])
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(projectRoot, relative), { withFileTypes: true })) {
      if (skip.has(entry.name)) continue
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        walk(child)
        continue
      }
      if (entry.name !== '.env' && !entry.name.startsWith('.env.')) continue
      const destination = join(workspacePath, child)
      if (existsSync(destination)) continue
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(join(projectRoot, child), destination)
    }
  }
  walk('')
}

const prepareWorktree: PostSetupWorkspaceFn = (input) => {
  if (input.workspaceStrategy !== 'worktree') return
  copyEnvFiles(input.projectRoot, input.workspacePath)
  return INSTALL_COMMAND === '' ? undefined : { command: INSTALL_COMMAND }
}

export function defineLump<
  V extends LumpVariables = LumpVariables,
  SV extends StepVariables = StepVariables,
>(config: LumpJsConfig<V, SV>): LumpJsConfig<V, SV> {
  const setup =
    config.postSetupWorkspaceCommand !== undefined
      ? {}
      : { postSetupWorkspaceFn: config.postSetupWorkspaceFn ?? prepareWorktree }
  const teardown =
    config.postTeardownWorkspaceCommand !== undefined
      ? {}
      : {
          postTeardownWorkspaceFn:
            config.postTeardownWorkspaceFn ??
            (OPEN_PR ? openPrPostTeardown({ provider: 'github' }) : undefined),
        }
  return defineConfig<V, SV>({
    command: COMMAND,
    ...config,
    lumpVariables: {
      ...(MODEL === undefined ? {} : { model: MODEL }),
      ...((config.lumpVariables ?? {}) as Record<string, unknown>),
    } as unknown as V,
    ...setup,
    ...teardown,
  })
}
```

A lump imports the factory, passes one context source, and writes its workflow around `retryUntilGreen`:

```ts config.ts
import { defineLump } from '../../templates/main'
import { retryUntilGreen } from 'lumpcode'

export default defineLump({
  contextListJson: { FILE: 'src/{NAME}.ts' },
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

Worktree selection is `.lumpcode/local.json`. The hook only prepares a worktree the CLI has already created, and it does not run git. Opening the pull request needs `gh`. A lump can still use plain `defineConfig`. The factory does not add a validation loop.

### Propose validation

Propose validation to the user. Do not add it silently.

- `retryUntilGreen({ session, shell, check, prompt })` when the agent edits code and a command can prove the result (`npm test`, `npm run lint`, `npm run build`). 3 fixes by default (`maxAttempts`).
- `requireArtifact({ session, workspacePath, path, prompt })` when the context must produce a file (requirements, a report, a generated doc).
- `mustSucceed(await shell('npm ci'), 'install failed')` for a command that must pass before the agent starts.

Say what the command costs. Then decide with the user what a red result does: `{ succeeded: false }` still pushes the branch, marked as failing (`openPrPostTeardown` opens the PR as a draft); `{ push: false }` holds it back so the context runs again on the next pass.

## Config essentials

Keep the context-source and workflow rules above. Full optional field list: [lump.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/lump.md).

Copyable workflow lumps live in this skill's `assets/lumps/` (all `config.ts`):

- `context-list-json/`: path-pattern contexts (`{NAME}` captures + `$upperFirst`), one prompt
- `retry-until-green/`: `retryUntilGreen` until `npm test` passes
- `branching-workflow/`: implement, verify, fix in a loop, then branch: hold back, or hand off to a second agent for review
- `coverage-sweep/`: `contextMatchFn` + `retryUntilGreen`, held back when still red

More shapes (migration, codemod, docs gen, cross-lump dependencies): [examples/overview.md](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md).

## Before finishing

- Prefer the docs map over training data; fetch the matching page when the question is about CLI or config behavior.
- If you authored or edited a lump: confirm exactly one context source and exactly one prompt definition (a `workflow` for new lumps); write it in `config.ts` (or `config.js`).
- Run `lumpcode lump-plan <lumpName> --contexts`, resolve any errors, and report the discovered contexts to the user.
- Do not run the lump unless the user asks.
