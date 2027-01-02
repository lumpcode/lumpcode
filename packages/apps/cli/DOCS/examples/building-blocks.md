# Building blocks

Small patterns that the bigger examples combine. Each one drops into any lump's [workflow](../author/workflows.md).

## Smoke test

One context, a prompt that edits nothing. Run it before a real campaign to check that the lump loads and the agent answers.

```ts .lumpcode/lumps/smokeTest/config.ts
import { defineConfig } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: [{ name: 'README', variables: { FILE: 'README.md' } }],
  async workflow({ context, agent }) {
    await agent.prompt(`Reply with one line: smoke OK for @${context.variables.FILE}. Do not edit any file.`)
  },
})
```

```bash
lumpcode lump-plan smokeTest --contexts   # one context: README
lumpcode run smokeTest
```

A laptop `run` never pushes, so press `e` at the end to leave the tree as is. To check your git remote and marker commits too, let a [worker](../start/worker.md) run it: it pushes `lump/smokeTest/README` with only the `LUMP: smokeTest - README` marker commit. Merge that branch, and `lumpcode lump-status --lumpName smokeTest` shows `README` as `finished`.

## Retry until green

Run your checks after the agent, and give it the output when they fail. `retryUntilGreen` from `lumpcode` does the loop and returns `{ succeeded, attempts, lastCheck }`. It never throws on a red check, so the workflow decides what a red branch means.

```ts .lumpcode/lumps/returnTypes/config.ts
import { defineConfig, fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/utils/{NAME}.ts' }),
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Add an explicit return type to every export in @${context.variables.FILE}.`,
      check: 'npm run typecheck && npm test',
      maxAttempts: 4,
    })
    return {
      succeeded: green.succeeded,
      message: green.succeeded ? 'Typecheck and tests green.' : `Still red after ${green.attempts - 1} fixes.`,
    }
  },
})
```

Returning `succeeded: false` still pushes the branch, marked as failing, so you can finish it by hand (and `openPr` opens it as a draft). Return `{ push: false }` instead when a red branch is not worth reviewing: nothing is pushed and the context stays to do. See [Decide what happens to the branch](../author/workflows.md#decide-what-happens-to-the-branch).

On a worker, the checks need installed dependencies in each worktree: set `"refreshCommand": "npm install"` in [project config](../config/project.md#prepare-every-worktree). Lint the one file, typecheck one package, or run one test folder when the full suite is slow: `check` is a plain string, so `` check: `npx eslint ${context.variables.FILE}` `` works.

### Retry until green, by hand

The same loop without the helper, when you need your own fix prompt or counter. It is a plain loop in the workflow.

```ts .lumpcode/lumps/returnTypes/config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

const MAX_FIXES = 4

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ FILE: 'src/utils/{NAME}.ts' }),
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    await session.prompt(`Add an explicit return type to every export in @${context.variables.FILE}.`)

    let tests = await shell('npm test')
    for (let fix = 1; !tests.succeeded && fix <= MAX_FIXES; fix++) {
      await session.prompt(`The tests still fail. Fix the code, not the tests.\n\n${tests.output.slice(-4000)}`)
      tests = await shell('npm test')
    }

    if (!tests.succeeded) return { push: false, message: `Tests still red after ${MAX_FIXES} fixes.` }
    return { message: 'Tests green.' }
  },
})
```

The fix prompts go to the same session, so the agent remembers what it already tried. Here a suite that stays red holds the branch back: the context stays to do and runs again on the next pass.

## Run the expensive part only when needed

A cheap first prompt decides; the expensive one runs only when needed.

```ts .lumpcode/lumps/bumpDeps/config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ PKG: 'packages/{NAME}/package.json' }),
  async workflow({ context, agent }) {
    const PKG = context.variables.PKG
    const triage = await agent.session({ model: 'fast-cheap-model' })
    const answer = await triage.prompt<{ needsBump: boolean }>(`Is any dependency in @${PKG} more than two majors behind? Do not edit.`, {
      answerFormat: { type: 'object', properties: { needsBump: { type: 'boolean' } }, required: ['needsBump'] },
    })
    if (!answer.succeeded || !answer.output.needsBump) return { message: 'Nothing to bump.' }

    await agent.prompt(`Bump outdated dependencies in @${PKG} to the latest minor, run the tests, fix what breaks.`)
    return { message: 'Dependencies bumped.' }
  },
})
```

`model` on the session overrides the lump's `agent.model` for that session only. `answerFormat` makes the answer JSON matching the schema ([Structured answers](../author/workflows.md#structured-answers)). The decision is an ordinary `if`, so any result can steer the rest: a prompt's output, a command's exit code, a file the agent wrote.

## Start a dev server for the agent

Give the agent a running app to click through, one per branch workspace, so parallel worktrees do not collide. Dependencies are already installed on a worker by [`refreshCommand`](../config/project.md#prepare-every-worktree).

```ts .lumpcode/helpers/devServer.ts
import { spawn, type ChildProcess } from 'node:child_process'

const servers = new Map<string, ChildProcess>()
let nextPort = 5173

export async function startDevServer(workspacePath: string): Promise<string> {
  const port = nextPort++
  const child = spawn('npm', ['run', 'dev', '--', '--port', String(port)], { cwd: workspacePath, detached: true, stdio: 'ignore' })
  servers.set(workspacePath, child)
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then(() => true, () => false)) return url
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`Dev server did not answer on ${url}`)
}

export function stopDevServer(workspacePath: string): void {
  const child = servers.get(workspacePath)
  if (child?.pid !== undefined) process.kill(-child.pid)
  servers.delete(workspacePath)
}
```

Start it at the top of the workflow and stop it in `finally`, so the server goes away even when a call fails:

```ts
async workflow({ agent, workspacePath }) {
  const url = await startDevServer(workspacePath)
  try {
    await agent.prompt(`The app runs at ${url}. Reproduce the bug there before you change code.`)
  } finally {
    stopDevServer(workspacePath)
  }
}
```

A full lump that uses it: [Labelled bugs, verified in a browser](issue-queues.md#labelled-bugs-verified-in-a-browser). Shared code goes in `.lumpcode/helpers/`. Helpers there may be `.ts` and imported with a relative path from `config.ts` or `config.js`.

## Open a pull request after push

Lumpcode stops at `git push`. On GitHub, `openPr` in `finish` opens the PR (it needs `gh` on `PATH`):

```ts config.ts
import { openPr } from 'lumpcode'

async finish({ branch, contexts, workspacePath, signal }) {
  if (branch === undefined) return // nothing pushed
  return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
},
```

A branch where a pushed context returned `succeeded: false` opens as a draft, and each returned `message` goes in the PR body. Options: [Recipes](../author/recipes.md#open-a-pull-request-after-push).

On another host, write `finish` yourself. It runs after the push, in the branch workspace, and `branch` is set only when the push succeeded (never on a laptop `run`):

```ts .lumpcode/helpers/openAzurePr.ts
import { execFileSync } from 'node:child_process'
import type { FinishInput } from 'lumpcode'

export function openAzurePr({ branch, contexts, workspacePath, log }: FinishInput) {
  if (branch === undefined) return
  const pushed = contexts.filter((entry) => entry.pushed).map((entry) => entry.context.name)
  try {
    execFileSync('az', [
      'repos', 'pr', 'create',
      '--source-branch', branch.name,
      '--target-branch', branch.baseBranch,
      '--title', `LUMP: ${pushed.join(', ')}`,
    ], { cwd: workspacePath, stdio: 'ignore' })
  } catch (error) {
    log(`No PR for ${branch.name}: ${String(error)}`)
  }
}
```

Then `finish: openAzurePr` in `config.ts`.

GitLab is the same with `glab mr create --source-branch … --target-branch … --title … --yes`. Catch errors: a PR that already exists should not fail the run.

## Pause when downstream is full

`disabled` can be a function. It runs on every pass, so a lump can switch itself off while the work it feeds is piling up, and back on once you catch up.

```ts config.ts
import fs from 'node:fs'

disabled: () => fs.readdirSync('.lumpcode/lumps/refactors/backlogItems/todo').length >= 3,
```

To pause by hand, set `disabled: true` in the lump's `config.ts`, push, and merge. The worker keeps running and skips the lump. Capping a lump's open branches is built in: [`maximumNumberOfConcurrentBranches`](../start/worker.md#day-to-day-on-your-laptop).

## Different schedules per lump

Commit one [group](../config/groups.md) per schedule under `.lumpcode/groups/`: here, a daily triage and everything else every five minutes. The main group excludes `triage`, or triage would also run every five minutes.

```json .lumpcode/groups/main.json
{
  "discoveryBranch": "main",
  "exclude": ["triage"],
  "cron": "*/5 * * * *"
}
```

```json .lumpcode/groups/triage.json
{
  "discoveryBranch": "main",
  "include": ["triage"],
  "cron": { "expression": "0 7 * * *", "timezone": "Europe/Paris" }
}
```

These two replace the scaffolded `global.json`: delete it, or it runs every lump a second time. Push, and the worker applies the change on its next check of the remote; no restart. If the worker was stopped at 07:00, the triage fires once when it starts again.

## Keep secrets out of git

Lumps that call an API need a token on the worker. Keep it in a gitignored file and load it from the config:

```ts config.ts
import fs from 'node:fs'

if (fs.existsSync('.lumpcode/.env')) process.loadEnvFile('.lumpcode/.env')
```

Add `.lumpcode/.env` to `.gitignore`. The token then lives only on the machines that need it. On a worker, the config loads in fresh worktrees: add `".lumpcode/.env"` to [`envFiles`](../config/project.md#prepare-every-worktree) so each one gets a copy.
