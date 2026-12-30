# First PR

Install the CLI, run `lumpcode setup`, and rehearse one lump on the branch you are on. Already ran a lump locally? [Try the worker](worker.md).

## 1. Check the prerequisites

- Node.js 22+
- A git repo with an `origin` you can push to, and a primary branch that exists there (usually `main`)
- Git `user.name` and `user.email` set (setup commits the Lumpcode files)
- A CLI agent on `PATH`, already logged in: `grok`, `copilot`, `claude`, `codex`, `opencode`, `agy`, or `dsh`

`lumpcode run` calls that agent, so it costs what your agent costs.

## 2. Install the CLI

```bash
npm i -g lumpcode
lumpcode --version
```

This also installs the library your lumps import from `lumpcode`. The repo needs no `package.json`.

## 2b. Optional: the `/lumpcode` skill

```bash
npx skills add lumpcode/skills
```

It helps the agent **in your editor** write and update lumps with current docs. It is not what runs inside a lump. Setup offers to install it.

## 3. Run setup

From the repo root, on the branch you want to rehearse on:

```bash
lumpcode setup
```

Setup is interactive. It checks git and your agents, then asks a few questions:

- **Project name**: guessed from the repo. Press Enter to keep it.
- **Primary branch**: guessed from `origin` (`main`, `dev`, …). It must exist on the remote.
- **Mode for this machine**: pick **shared** on your laptop. It means "rehearse here, never reset, never push".
- **Format of the first lump**: **TypeScript** (the default) or JavaScript. Setup also writes `.lumpcode/tsconfig.json`, which gives your editor the types. It never installs packages.
- **Agent**: one of the agents it found on `PATH`, written as the lump's `agent.command`. With none found, it links to [Agents](../author/agents.md) and asks for a command tag.
- **Lump name**: `myFirstLump` by default.

It writes `.lumpcode/` (with the `global` [group](../config/groups.md) a worker will use later) and a first lump at `.lumpcode/lumps/myFirstLump/`, then **pauses so you can edit the config**.

Point the lump at files that exist in this repo. Replace the config setup wrote with this one, which ports every component folder that has an `index.tsx` and a test:

```ts .lumpcode/lumps/myFirstLump/config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({
    COMPONENT: 'src/components/{NAME}/index.tsx',
    TEST: 'src/components/{NAME}/index.test.tsx',
  }),
  async workflow({ context, agent }) {
    const { COMPONENT, TEST } = context.variables
    await agent.prompt(`Port @${COMPONENT} to Vue 3 and update @${TEST}.`)
  },
})
```

Each folder name `{NAME}` where both files exist becomes one **context**, one unit of work. Its paths are in `context.variables`, so `@${COMPONENT}` becomes `@src/components/UserCard/index.tsx`. `workflow` runs once per context; this one sends one prompt to your agent. In `agent`, use `'grok'`, `'copilot'`, `'codex'`, `'opencode'`, `'antigravity'`, or `'deepseek-harness'` if that is your agent. Tests, retries and a second agent come later, in [Write a workflow](../author/workflows.md).

Not sure yet? Keep the stub setup wrote. It is already a `workflow`: one context per file with the lump's suffix (`.ts` for TypeScript, `.js` for JavaScript; setup asks for another suffix only when the repo has none of those files), and one prompt asking the agent to improve that file. A run handles one file, which is a cheap first run.

## 4. Rehearse on this branch

When you press Enter, setup commits and pushes the `.lumpcode/` files (or prints the git commands if you prefer), lists the contexts it found, and asks before calling the agent. No contexts? It pauses again so you can fix the paths.

The run happens **in place**: the agent edits files in this folder, on this branch. A dirty tree is fine. Nothing is pushed and no `lump/…` branch is created.

When the run finishes, setup prints the branch it ran on and leaves the changes uncommitted. Review them, commit, push this branch, and open a PR yourself.

After editing the lump, check it without calling the agent, then run it again:

```bash
lumpcode lump-plan myFirstLump --contexts
lumpcode run myFirstLump
```

`lumpcode run` works in place the same way, then lists the changed files and asks:

- `c` to commit the changes with `LUMP: myFirstLump - <context>` markers (still no push)
- `e` to leave the tree as is

Committed contexts stay `toDo` until you push this branch; until then, the next `run` picks them again.

## Next: let a worker do it

A laptop run is how you check a lump. A **worker** is how you use it: a second clone that runs every lump on a schedule and pushes one branch per run while you review. Make sure `.lumpcode/` is committed and pushed, `.lumpcode/groups/global.json` included, then [leave a worker running](worker.md).

Scripts and CI that cannot answer prompts use `lumpcode project-setup` (flags only) instead of `setup`. See [Commands](../reference/commands.md#lumpcode-project-setup).
