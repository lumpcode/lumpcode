# Overview

Lumpcode runs your coding agent through work too big for one chat, one reviewable branch at a time. Each lump is a small software factory as code, committed in your repo. You need git and a CLI agent. There is no account and no database.

## What it does

Some work is a list, not a task: two hundred components to migrate, forty tickets, every module that has no test. You describe that list once as a **lump**, a folder in your repo with three things:

- **what to work on**: a path pattern, a ticket folder, an API you query
- **what to do with each piece**: a [workflow](../author/workflows.md), one TypeScript function that prompts the agent, runs your build or tests, and retries with the failure output
- **which agent**: Grok Build, Claude Code, Copilot, Codex, OpenCode, or your own

Each piece of work is a **context**. Lumpcode takes the next unfinished one, runs the agent on it inside your repo, where your skills, `AGENTS.md`, and docs already are, commits the result, and pushes a branch. Open that branch as a pull request yourself, or have it [opened automatically after the push](../author/recipes.md#open-a-pull-request-after-push). Fix it if the agent missed, and merge. The next run skips what you merged.

```text
.lumpcode/lumps/portToVue/config.ts       what to work on, the workflow, which agent
          │
          ▼
worker (lumpcode start)                   next unfinished context, one branch
          │
          ▼
lump/portToVue/UserCard  →  PR  →  merge  →  next pass picks DataTable
```

On your laptop, `lumpcode run` rehearses the same loop in place on your current branch, so you can check the workflow before a worker takes over.

New to the idea? Read [What is a software factory?](software-factory.md) for how Lumpcode compares with prompting an agent by hand or wrapping it in a shell loop.

## Where to start

<div class="docs-cards">
<a class="docs-card" href="first-pr.md"><strong>First PR</strong>Install, run <code>lumpcode setup</code>, rehearse one lump on your laptop.</a>
<a class="docs-card" href="worker.md"><strong>Leave a worker running</strong>A second clone that keeps pushing branches while you review.</a>
<a class="docs-card" href="../examples/overview.md"><strong>Examples</strong>Migrations, issue queues, ticket backlogs, lumps that feed lumps.</a>
<a class="docs-card" href="observe.md"><strong>Watch it work</strong>Dashboard, live transcripts, logs, and status from git.</a>
</div>

## What it does not do

- It never merges. You do.
- It stops at `git push`. Opening the pull request is yours, or opt-in with [`openPrPostTeardown`](../author/recipes.md#open-a-pull-request-after-push).
- It never pushes agent work to your main branch. Work lands on `lump/<lumpName>/…` branches.

## Packages

| Package | Install when |
| --- | --- |
| [`@lumpcode/cli`](https://www.npmjs.com/package/@lumpcode/cli) | Always. This is the `lumpcode` command. |
| [`@lumpcode/cli-utils`](https://www.npmjs.com/package/@lumpcode/cli-utils) | You write `config.ts` and want `defineConfig` and typed helpers. |
| [`@lumpcode/recipes`](https://www.npmjs.com/package/@lumpcode/recipes) | You want a plug-and-run factory in one call (`featureBacklog`, …) or kit pieces: retry until green, open a PR after push. |

Add the last two to the project `package.json`, not only globally, so a worker clone gets them from `npm install`.
