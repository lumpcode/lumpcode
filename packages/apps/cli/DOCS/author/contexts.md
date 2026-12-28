# Contexts

A context is one unit of work: a file, a component and its test, a ticket, a package. The lump's `contexts` field says which ones exist: a list, or a function that returns one. Order them if the campaign is a queue.

Every context has:

- **`name`**: unique, letters, digits, `_` and `-` only. It names the branch and the marker commit.
- **`variables`**: a JSON object your [workflow](workflows.md) reads from `context.variables` to build its prompts and commands. Values can be any JSON value (strings, numbers, booleans, arrays, objects).
- **`options`** (optional): `priority` (lower runs sooner) and `dependsOnContexts`.

```ts config.ts
async workflow({ context, agent }) {
  const { COMPONENT, TEST } = context.variables
  await agent.prompt(`Port @${COMPONENT} to Vue 3 and update @${TEST}.`)
}
```

Write `contexts` before `workflow`. `defineConfig` infers the variables from `contexts`, so `context.variables.COMPONENT` is typed in the workflow without annotation. An inline `contexts` function must come before `workflow` for its variables to reach the workflow's types; a list, a named function or a kit helper works in any order.

## A fixed list

A list is taken as written. Files named in `variables` do not have to exist.

```ts config.ts
contexts: [
  { name: 'README', variables: { FILE: 'README.md' } },
  { name: 'CONTRIBUTING', variables: { FILE: 'CONTRIBUTING.md' } },
],
```

## A function

Return `{ name, variables, options? }[]` from anywhere: a folder of tickets, a JSON or YAML file, your issue tracker, a code-quality API. The function can be `async`.

```ts config.ts
async contexts() {
  const response = await fetch('https://tracker.example.com/api/issues?label=agent')
  const issues = (await response.json()) as { id: number; title: string; body: string; severity: number }[]
  return issues.map((issue) => ({
    name: `issue-${issue.id}`,
    variables: { TITLE: issue.title, BODY: issue.body },
    options: { priority: issue.severity },
  }))
},
```

It receives:

| Input | Holds |
| --- | --- |
| `projectRoot` | The tree the config was loaded from. Read files relative to it. |
| `discoveryBranch` | The branch being scanned, so one lump can return different work per branch. |
| `lumpVariables` | The lump's own data. |
| `trigger` | `'cron'` (a group's schedule) or `'run'` (`lumpcode run`). |
| `files()` | Every file and folder of the tree (`{ path, isDir }`), tracked and untracked, ignored files left out. The repo is walked on the first call only; a function that never calls it never walks the repo. |

```ts config.ts
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async contexts({ projectRoot }) {
  return JSON.parse(await readFile(join(projectRoot, '.lumpcode/lumps/docs/list.json'), 'utf8'))
},
```

`contexts` runs while the config loads, also in shared discovery slots: keep it a read, never a place to install or build. What it needs at load time comes from [`envFiles` and `refreshCommand`](../config/project.md#prepare-every-worktree). To keep the function in its own file, import it in `config.ts` (`import contexts from './tickets.ts'`). Real versions of this: [Fix what a tool reports](../examples/issue-queues.md). For ticket folders, use the [folder backlog](backlog.md) recipe instead of writing your own.

## Path templates: `fromPathTemplate`

The kit helpers return a `contexts` function. Import them from `lumpcode`.

`fromPathTemplate` is the most common source. Each key becomes a variable, each value is a path with `{…}` captures. Lumpcode reads `files()` and creates one context per capture where **every** path exists.

```ts config.ts
import { defineConfig, fromPathTemplate } from 'lumpcode'

export default defineConfig({
  contexts: fromPathTemplate({
    COMPONENT: 'src/components/{NAME}/index.tsx',
    TEST: 'src/components/{NAME}/index.test.tsx',
  }),
  async workflow({ context, agent }) { /* … */ },
})
```

With `src/components/UserCard/` and `src/components/DataTable/` both holding the two files, that is two contexts, `UserCard` and `DataTable`. A folder missing its test is skipped. Several captures are joined with `-` in the name, and a `/` or `.` inside a capture becomes `-`: `src/{NAME}.ts` names `src/utils/date.ts` `utils-date`. A capture used twice in one path matches only where both places hold the same text: `src/app/{NAME}/{NAME}.component.ts` skips `src/app/foo/bar.component.ts`. Write paths without a leading `./`.

When file names follow a naming convention, a modifier makes the on-disk text match the transformed capture:

```ts
COMPONENT: 'src/components/{NAME}/$upperFirst{NAME}.tsx',
```

| Modifier | On disk |
| --- | --- |
| `$upperFirst` | `UpperFirst` |
| `$camelCase` | `camelCase` |
| `$pascalCase` | `PascalCase` |
| `$kebabCase` | `kebab-case` |
| `$snakeCase` | `snake_case` |
| `$lowerCase` | `lowercase` |

The second argument sets options per context ([Order and dependencies](#order-and-dependencies)):

```ts config.ts
contexts: fromPathTemplate(
  { FILE: 'src/{NAME}.ts' },
  { options: ({ name }) => (name === 'api' ? { priority: 2, dependsOnContexts: ['schema'] } : undefined) },
),
```

## Scan files: `matchFiles`

`matchFiles` calls your function once per file and folder of `files()`. Return `undefined` (or `null`) to skip, or a context to include.

```ts config.ts
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, matchFiles } from 'lumpcode'

export default defineConfig({
  contexts: matchFiles(({ isDir, path }, { projectRoot }) => {
    if (isDir || !path.endsWith('.ts') || path.endsWith('.test.ts')) return undefined
    if (existsSync(join(projectRoot, path.replace(/\.ts$/, '.test.ts')))) return undefined
    return { name: path.replaceAll('/', '_').replace(/\.ts$/, ''), variables: { SOURCE: path } }
  }),
  async workflow({ context, agent }) { /* … */ },
})
```

Matches that return the same `name` merge into one context, so you can group several files: variables and options merge, the later match wins, the first match fixes the order. The second argument is the [function's input](#a-function).

## Order and dependencies

| Option | Effect |
| --- | --- |
| `priority` | Lower runs first. |
| `dependsOnContexts` | Wait until every listed context is **finished** (merged), not just pushed. |

```ts config.ts
contexts: [
  { name: '01-schema', variables: { TICKET: 'Add the user_profile table' }, options: { priority: 1 } },
  { name: '02-api', variables: { TICKET: 'GET/PATCH /me/profile' }, options: { priority: 2, dependsOnContexts: ['01-schema'] } },
],
```

To wait on another lump, write `<otherLumpName>/<contextName>`. The `/` is only allowed there, never in a context `name`.

## Group several per branch

`numberOfContextsPerBranch: 10` puts ten contexts on one branch, one marker commit each. The workflow runs once per context, one after the other in the same branch workspace. Use it when diffs are small and ten one-line PRs would waste review time.

Per-branch discovery (`discoveryBranch`, `discoveryBranches`) is explained in [How a run works](../start/run.md#several-branches). Every field: [Lump config](../config/lump.md).
