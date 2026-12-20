# Lumpcode

**Stop being the loop. Define the work once.** 40 components to port, every GitHub issue labelled `agent`, every test file to strengthen: say where the items come from and what to do with each one, in a **lump**, a folder in your repo. Your coding agent works through it, one branch per item, and you review diffs, not a chat. Open source and git only: no account, no database, no backend.

A lump is a small software factory, as code: one TypeScript file in three parts. `contexts` returns the items (files, tickets, issues, anything your code can read), `workflow` says what to do with each one (prompts, commands, checks, retries), and an optional `postTeardownWorkspaceFn` runs after the push, for example to open the pull request. It works with the agent you already use (Grok Build, Claude Code, Copilot, Codex, OpenCode, or your own). You commit it like the rest of your code, so changing a lump is a pull request. Make it as narrow as one migration or as broad as a spec backlog that keeps growing.

Lumpcode runs your coding agent through the lump item by item, inside your repo, so the agent has your skills, `AGENTS.md`, and docs from the first run. It pushes a branch for each item, which you review as a PR (opened by you, or by a helper after the push) or let your CI merge. Git is the only state: progress lives in your branches and commits, so it always picks up where it left off.

Try a lump on your laptop, then leave a **worker** running: a second clone you never edit, or better, an always-on machine. That is what Lumpcode is built for.

**Built by its own lumps.** More than half of the pull requests merged into this repo came from its own lumps: one hunts bugs and another fixes them, one turns ideas into tickets for four backlogs, and small ones polish, trim, and rewrite. Read them in [`.lumpcode/lumps/`](.lumpcode/lumps).

## Quick start

Requires Node.js 22+, a git repo you can push to, and a CLI agent on `PATH`.

```bash
npm i -g lumpcode
lumpcode setup
```

`setup` creates `.lumpcode/`, writes a first lump, and runs it on your current branch. Nothing is pushed until you push. A lump looks like this:

```ts
// .lumpcode/lumps/portToVue/config.ts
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

Every component folder with both files is one unit of work. The workflow is plain TypeScript: it prompts the agent, runs that component's tests, and hands failures back until they pass. Once your lump looks right, a worker runs them all, one branch each. The `lumpcode` import comes with the global install, so the repo needs no `package.json`.

Optional: `npx skills add lumpcode/skills` teaches the agent in your editor to write and fix lumps.

## Docs

Start at [lumpcode.com/docs](https://www.lumpcode.com/docs/start/overview) or browse the same pages in [`packages/apps/cli/DOCS/`](packages/apps/cli/DOCS/README.md):

- [First PR](packages/apps/cli/DOCS/start/first-pr.md) and [Leave a worker running](packages/apps/cli/DOCS/start/worker.md)
- [Examples](packages/apps/cli/DOCS/examples/overview.md): migrations, issue queues, ticket backlogs, lumps that feed lumps
- [Watch it work](packages/apps/cli/DOCS/start/observe.md): dashboard, transcripts, status
- [Commands](packages/apps/cli/DOCS/reference/commands.md)
- Upgrading from 0.10: [Migrate to 0.11](packages/apps/cli/DOCS/reference/migrate-0-11.md)

## Packages

| Package | Role |
| --- | --- |
| [`lumpcode`](packages/apps/cli-meta) | The `lumpcode` command and the whole authoring library (`defineConfig`, recipes, kit). This is what you install and import. |
| [`@lumpcode/cli`](packages/apps/cli) | The CLI runtime behind the `lumpcode` command |
| [`@lumpcode/cli-utils`](packages/apps/cli/cli-utils) | `defineConfig` and typed helpers for `config.ts`, exported by `lumpcode` |
| [`@lumpcode/recipes`](packages/recipes) | Plug-and-run factories in one function call (`featureBacklog`, …), plus a kit: retry until green, open a PR after push. Exported by `lumpcode` |
| [`@lumpcode/core`](packages/core) | The engine behind the CLI. Not meant for direct use. |
| [`@lumpcode/cli-types`](packages/apps/cli/cli-types) | Types only |
| `packages/apps/website` | [lumpcode.com](https://www.lumpcode.com), not published |

Open source under [Apache 2.0](LICENSE). Contributing: see [GIT-FLOW.md](GIT-FLOW.md).

## Why the name

> *Named after the **lumpfish**: a small cleaner fish that salmon farmers add to their pens to quietly pick parasites off the salmon. Lumpcode plays the same role in your codebase, steadily working through the long tail of coding chores one batch at a time, without flooding you with PRs.*

<p align="center">
  <img src="assets/lumpfish.jpg" alt="A young lumpfish swimming straight at the camera, fins spread" width="240"><br>
  <em>Small, a bit goofy, works through the whole list.</em><br>
  <sub>Photo: <a href="https://commons.wikimedia.org/wiki/File:Merivarblane.jpg">Tiit Hunt</a>, <a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a>, via Wikimedia Commons (resized).</sub>
</p>

The name has a second reading: **LUMP**, a **Loop Using Multiple Prompts**. That is where it started; a lump today is a whole factory.
