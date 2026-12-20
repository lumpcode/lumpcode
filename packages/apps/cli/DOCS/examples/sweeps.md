# Migrations and sweeps

Lumps that walk the codebase: one component, file, or module per context, until nothing matches anymore.

## A migration that shrinks as it goes

Move every Vue component from scoped CSS to Tailwind classes. The matcher only picks components that **still** have a `<style>` block, so migrated ones drop out of the list and the campaign ends by itself.

```ts .lumpcode/lumps/cssToTailwind/config.ts
import fs from 'node:fs'
import { defineConfig, matchFiles } from 'lumpcode'

export default defineConfig({
  agent: { command: 'copilot' },
  contexts: matchFiles(({ isDir, path }) => {
    const match = /^src\/components\/([^/]+)\/\1\.vue$/.exec(path)
    if (isDir || match === null) return undefined
    if (!fs.readFileSync(path, 'utf8').includes('<style')) return undefined
    return { name: match[1]!, variables: { VUE_FILE: path } }
  }),
  async workflow({ context, agent }) {
    await agent.prompt(
      `Migrate @${context.variables.VUE_FILE} to Tailwind. Follow @.lumpcode/lumps/cssToTailwind/tailwind.md.`,
    )
  },
  numberOfContextsPerBranch: 3,
  maximumNumberOfConcurrentBranches: 2,
})
```

```md .lumpcode/lumps/cssToTailwind/tailwind.md
Replace as much of the component's CSS as possible with Tailwind classes.
Behavior and rendering must not change.

- If a group of classes repeats, put it in one well-named variable in the component.
- Keep CSS that overrides a third-party component when the Tailwind version would be messy.
- Before removing a class name, check that no test selects on it. If one does, keep the name.
- Look at components that are already Tailwind-only for the house style.
```

- Three components per branch keeps each PR reviewable; two open branches at most keeps the queue from outrunning review.
- The instructions are a file next to the config, so they read like a note to a colleague and diff cleanly. The prompt only points the agent at it.
- The same shape works for React to Vue, class components to hooks, or one test runner to another. Change the matcher's "still to do" test.

## A codemod, ten files per PR

Remove a dependency file by file. Each file is a context; ten share a branch, so the reviewer sees one PR per ten files instead of ten one-line PRs.

```ts .lumpcode/lumps/dropLodash/config.ts
import fs from 'node:fs'
import { defineConfig, matchFiles } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: matchFiles(({ isDir, path }) => {
    if (isDir || !/\.(ts|tsx|js|jsx)$/.test(path)) return undefined
    if (!/from ['"]lodash/.test(fs.readFileSync(path, 'utf8'))) return undefined
    return { name: path.replaceAll('/', '_').replaceAll('.', '_'), variables: { FILE: path } }
  }),
  async workflow({ context, agent }) {
    await agent.prompt(
      `Rewrite @${context.variables.FILE} to stop importing lodash. Use native equivalents and keep behavior identical.`,
    )
  },
  numberOfContextsPerBranch: 10,
})
```

The ten contexts of a branch run one after the other in the same branch workspace, each with its own marker commit.

## An inventory, then a migration

Some migrations need a human or a script to decide the scope first. Write the list once, commit it next to the lump, and let the lump work through it with per-file hints.

```json .lumpcode/lumps/unifyNumberFormat/candidates.json
[
  { "name": "orders-table", "variables": { "FILE": "src/orders/OrdersTable.vue", "LEGACY": "formatPrice, toFixed2" } },
  { "name": "kpi-card", "variables": { "FILE": "src/dashboard/KpiCard.vue", "LEGACY": "formatPercent" } }
]
```

```ts .lumpcode/lumps/unifyNumberFormat/config.ts
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig, retryUntilGreen } from 'lumpcode'

type Candidate = { name: string; variables: { FILE: string; LEGACY: string } }

export default defineConfig({
  agent: { command: 'copilot' },
  async contexts({ projectRoot }): Promise<Candidate[]> {
    return JSON.parse(await readFile(join(projectRoot, '.lumpcode/lumps/unifyNumberFormat/candidates.json'), 'utf8'))
  },
  async workflow({ context, agent, shell }) {
    const { FILE, LEGACY } = context.variables
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt:
        `In @${FILE}, replace the legacy number helpers (${LEGACY}) with formatNumber from ` +
        'src/utils/formatNumber. Output must render the same.',
      check: 'npm run lint && npm run typecheck',
    })
    return { succeeded: green.succeeded }
  },
})
```

The `contexts` function reads the list as written: files do not have to exist yet, and each item can carry its own variables. Regenerate the file when the scope changes; finished items stay finished because status comes from git, not from the list.

## One standard per module

Bring every helper under `src/utils/` to the same layout (`main.ts`, `index.ts`, `unit.test.ts`). The prompt is one line because the repo already has a skill that explains the standard. The check verifies the layout and runs that module's tests.

```ts .lumpcode/lumps/utilCleanup/config.ts
import { defineConfig, matchFiles, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'copilot' },
  contexts: matchFiles(({ path }) => {
    const match = /^src\/utils\/([^/.]+)(\.ts)?$/.exec(path)
    if (match === null || match[1] === 'index') return undefined
    return { name: match[1]!, variables: { UTIL_PATH: path, UTIL: match[1]! } }
  }),
  async workflow({ context, agent, shell }) {
    const dir = `src/utils/${context.variables.UTIL}`
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Follow @.agents/skills/util-cleaning/SKILL.md for the util at @${context.variables.UTIL_PATH}.`,
      check:
        `test -f ${dir}/main.ts && test -f ${dir}/index.ts && test -f ${dir}/unit.test.ts` +
        ` && npm run typecheck && npx vitest run ${dir}`,
      maxAttempts: 4,
    })
    return { succeeded: green.succeeded }
  },
  numberOfContextsPerBranch: 2,
  maximumNumberOfConcurrentBranches: 1,
})
```

The matcher accepts both a folder (`src/utils/slugify/`) and a loose file (`src/utils/slugify.ts`), so already-clean and not-yet-clean utils share one context name: `matchFiles` merges matches with the same name.

## Tests where they are missing

Every source file without a sibling `.test.ts` becomes a context. Once the test exists, the file stops matching.

```ts .lumpcode/lumps/addTests/config.ts
import fs from 'node:fs'
import { defineConfig, matchFiles } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: matchFiles(({ isDir, path }) => {
    if (isDir || !path.startsWith('src/') || !path.endsWith('.ts')) return undefined
    if (path.endsWith('.test.ts') || path.endsWith('.d.ts')) return undefined
    if (fs.existsSync(path.replace(/\.ts$/, '.test.ts'))) return undefined
    return { name: path.replaceAll('/', '_').replace(/\.ts$/, ''), variables: { SOURCE: path } }
  }),
  async workflow({ context, agent, shell }) {
    const source = context.variables.SOURCE
    const testFile = source.replace(/\.ts$/, '.test.ts')
    await agent.prompt(
      `Write a Vitest suite for @${source}, saved as ${testFile}. Cover every exported function. Run it and make it pass.`,
    )
    const tests = await shell(`npx vitest run ${testFile}`)
    return tests.succeeded ? {} : { push: false, message: `${testFile} is missing or red.` }
  },
  maximumNumberOfConcurrentBranches: 5,
})
```

The workflow runs the new suite itself, so a missing or red test file never becomes a branch: the context stays to do and runs again on the next pass.
