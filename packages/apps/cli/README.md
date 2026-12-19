# Lumpcode CLI

**Stop being the loop. Define the work once.** Say where the items come from and what to do with each one, in a **lump**, a folder in your repo. Your coding agent works through it, one branch per item, and you review diffs, not a chat. Open source and git only: no account, no database, no backend.

A lump is a small software factory, as code: `contexts` returns the items, `workflow` says what to do with each one (prompts, commands, checks, retries), and an optional `postTeardownWorkspaceFn` runs after the push. Make it as narrow as one migration or as broad as a spec backlog that keeps growing. You commit it like the rest of your code.

Lumpcode runs your coding agent through the lump item by item, inside your repo, so the agent has your skills, `AGENTS.md`, and docs from the first run. It pushes a branch for each item, which you review as a PR or let your CI merge. Git is the only state, so it always picks up where it left off.

Full docs: [lumpcode.com/docs](https://www.lumpcode.com/docs/start/overview).

## Install

Requires Node.js 22+, a git repo you can push to, and a CLI agent on `PATH` (Grok Build, Claude Code, Copilot, Codex, OpenCode, or your own).

```bash
npm i -g lumpcode
```

This installs the `lumpcode` command and the library your lumps import (`import { defineConfig } from 'lumpcode'`). This package, `@lumpcode/cli`, is the runtime behind that command.

Optional: `npx skills add lumpcode/skills` teaches the agent in your editor to write and fix lumps.

## First run

From the root of your repo:

```bash
lumpcode setup
```

`setup` creates `.lumpcode/`, writes a first lump, and runs it on your current branch. Nothing is pushed: review the changes, type `c` to commit them, and push yourself. Walkthrough: [First PR](https://www.lumpcode.com/docs/start/first-pr).

## A lump

`.lumpcode/lumps/portToVue/config.ts`:

```ts
import { defineConfig, fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({
    COMPONENT: 'src/components/{NAME}/index.tsx',
    TEST: 'src/components/{NAME}/index.test.tsx',
  }),
  async workflow({ context, agent, shell }) {
    const { COMPONENT, TEST } = context.variables
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Port @${COMPONENT} to Vue 3 and update @${TEST}.`,
      check: `npx vitest run ${TEST}`,
    })
    return { succeeded: green.succeeded }
  },
})
```

Every folder where both files exist becomes one **context**, one unit of work. The `workflow` runs once per context: it prompts the agent, runs that component's tests, and hands failures back until they pass. It is plain TypeScript, so a second agent, a loop, or a call to your issue tracker is ordinary code. Guide: [Write a workflow](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md).

The `lumpcode` import comes with the global install, so the lump runs in any repo, laptop or worker clone, with no `package.json` or `npm install`. Check it without calling the agent:

```bash
lumpcode lump-plan portToVue --contexts
```

More shapes: the [examples](https://www.lumpcode.com/docs/examples/overview).

## Leave a worker running

Commit and push `.lumpcode/`, including the `global` group `setup` wrote (`.lumpcode/groups/global.json`: every lump, every five minutes). On a second clone you never edit (another folder is enough), set `"mode": "dedicated"` in `.lumpcode/local.json` and start the worker:

```bash
lumpcode start           # runs the lumps of your groups on their schedules, in the background
lumpcode worker-status   # is it running, what is queued and running
lumpcode dashboard       # the same, live in the browser
lumpcode transcript --lumpName portToVue   # follow the agent
lumpcode stop
```

Each run takes the next unfinished context, runs the agent, and pushes `lump/portToVue/<context>`. Open the PR yourself, or have it [opened automatically after the push](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/recipes.md#open-a-pull-request-after-push); then review and merge. New lumps and [groups](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/config/groups.md) are picked up when you merge them, with no restart. Another folder is enough to start; an always-on machine is what the worker is built for. Guide: [Leave a worker running](https://www.lumpcode.com/docs/start/worker).

## Docs

| Page | Contents |
| --- | --- |
| [First PR](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/first-pr.md) | Install, setup, rehearse on your laptop |
| [Worker](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/worker.md) | A second clone that keeps pushing branches |
| [Watch it work](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/observe.md) | Dashboard, transcripts, logs, status |
| [Examples](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/examples/overview.md) | Migrations, issue queues, backlogs, pipelines |
| [Write a lump](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/write-a-lump.md) | Contexts, agents, the config |
| [Write a workflow](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/workflows.md) | Prompts, commands, retries, what gets pushed |
| [Commands](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/commands.md) | Every subcommand and flag |
| [All pages](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/README.md) | The full docs index |

## Related packages

| Package | Role |
| --- | --- |
| [`lumpcode`](https://www.npmjs.com/package/lumpcode) | What you install and import: this CLI plus everything below, at one exact version |
| [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils) | `defineConfig` and the workflow types for `config.ts` |
| [`@lumpcode/recipes`](https://www.npmjs.com/package/@lumpcode/recipes) | Plug-and-run factories in one function call (`featureBacklog`, …), plus a kit for your workflows: `retryUntilGreen`, `requireArtifact`, open a PR after push |

Import these from `lumpcode`. Importing a `@lumpcode/*` package directly needs it installed in the project. All packages: [Packages](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/packages.md).

## Development

From `packages/apps/cli`: `npm test` (unit), `npm run test:e2e` (scenarios, through `bin/lumpcode.js` and Node). See `scripts/run-e2e.mjs` and `src/e2e/`.
