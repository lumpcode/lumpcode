# Write a lump

A lump needs two things: a way to find the units of work, and a workflow that does the work on each one. Everything else is optional.

## Create the folder

```bash
lumpcode lump-create myLump
```

The CLI loads `config.ts` or `config.js` from `.lumpcode/lumps/<lumpName>/`. `lump-create` writes a starter `config.ts` (TypeScript is the default; `--config js` for JavaScript): a `contexts` function that keeps the top-level `src/*.ts` files and a `workflow` that sends one prompt per file. It sets `agent: { command: 'claude-code' }` only when neither `project.json` nor `local.json` sets a `command`. Rewrite it as below.

Import helpers and recipes from `lumpcode`. They come with `npm i -g lumpcode`, so the lump runs on a laptop or a worker clone with no `package.json` or `npm install`. To pin a version, or to import `@lumpcode/*` packages directly, see [Packages](../reference/packages.md).

## The two required pieces

**1. `contexts`**, the units of work, written first:

| Form | Use when |
| --- | --- |
| A list | You list them by hand |
| A function | Units come from somewhere else: ticket folders, an API, a YAML file |
| A kit helper: `fromPathTemplate`, `matchFiles` | Units match path patterns (`src/components/{NAME}/index.tsx`), or you scan every file and decide in code |

**2. A `workflow`**, the async function that does the work for one context:

```ts .lumpcode/lumps/myLump/config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/utils/{NAME}.ts' }),
  async workflow({ context, agent }) {
    await agent.prompt(`Add an explicit return type to every export in @${context.variables.FILE}.`)
  },
})
```

`{NAME}` is captured from real files. Each match is one context, and its variables are in `context.variables`. `agent` is the agent `agent.prompt` talks to. When the workflow returns on a worker, Lumpcode commits each context with its `LUMP:` marker and pushes the branch. On a laptop, `run` asks whether to commit and never pushes: [How a run works](../start/run.md#one-run-step-by-step).

From there the workflow is ordinary code: run your tests with `shell`, retry with the failure output, open a second agent, or hold the branch back. Optional `prepare` and `finish` hooks run once per branch, before and after the workflow loop; `finish` is where you call `openPr` to open a pull request after the push ([Prepare and finish a branch](workflows.md#prepare-and-finish-a-branch)). Details: [Contexts](contexts.md), [Write a workflow](workflows.md), [Agents](agents.md).

## Preview, then run

```bash
lumpcode lump-plan myLump                 # validate
lumpcode lump-plan myLump --contexts      # what would run
lumpcode run myLump
```

`lump-plan` never calls the agent or touches git. On a laptop, `run` edits your current branch; see [First PR](../start/first-pr.md#4-rehearse-on-this-branch).

## Leave out the defaults

Only write what you change. These are already the default:

- `numberOfContextsPerBranch: 1`
- `verbose`, `keepHistory`: off
- `timeoutMillis`: 2 hours for the whole workflow (and `prepare`)
- `agent`, when your [recipe](recipes.md) sets it, or `agent.command` when `project.json` or `local.json` sets a `command`
- `baseBranch`, unless this lump should land somewhere other than the primary branch

Next: copy a shape from the [examples](../examples/overview.md), or turn a folder of tickets into a lump with the [folder backlog](backlog.md). Upgrading a lump written before 0.12? See [Migrate to 0.12](../reference/migrate-0-12.md).
