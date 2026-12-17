# Contexts

A context is one unit of work: a file, a component and its test, a ticket, a package. Pick one way to find them, then order them if the campaign is a queue.

Every context has:

- **`name`**: unique, letters, digits, `_` and `-` only. It names the branch and the marker commit.
- **`variables`**: values your [workflow](workflows.md) reads from `context.variables` to build its prompts and commands.
- **`options`** (optional): `priority` (lower runs sooner) and `dependsOnContexts`.

```ts config.ts
async workflow({ context, agent }) {
  const { COMPONENT, TEST } = context.variables
  await agent.prompt(`Port @${COMPONENT} to Vue 3 and update @${TEST}.`)
}
```

## Path patterns: `contextListJson`

The most common source. Each key becomes a variable, each value is a path with `{…}` captures. Lumpcode scans the repo and creates one context per capture where **every** path exists.

```ts config.ts
contextListJson: {
  COMPONENT: 'src/components/{NAME}/index.tsx',
  TEST: 'src/components/{NAME}/index.test.tsx',
},
```

With `src/components/UserCard/` and `src/components/DataTable/` both holding the two files, that is two contexts, `UserCard` and `DataTable`. A folder missing its test is skipped. Several captures are joined with `-` in the name. Write paths without a leading `./`.

When file names follow a naming convention, a modifier makes the on-disk text match the transformed capture:

```ts
COMPONENT: 'src/components/{NAME}/$upperFirst{NAME}.tsx',
```

| Modifier | On disk |
| --- | --- |
| `$upperFirst` | `UpperFirst` |
| `$camel` | `camelCase` |
| `$pascal` | `PascalCase` |
| `$kebab` | `kebab-case` |
| `$snake` | `snake_case` |
| `$lower` | `lowercase` |

## A fixed list

An array is taken as written. Files named in `variables` do not have to exist.

```ts config.ts
contextListJson: [
  { name: 'README', variables: { FILE: 'README.md' } },
  { name: 'CONTRIBUTING', variables: { FILE: 'CONTRIBUTING.md' } },
],
```

`contextListJson` can also be a path to a JSON file holding either shape.

## Built in code: `getContextListFn`

Return `{ name, variables, options? }[]` from anywhere: a folder of tickets, a YAML file, your issue tracker, a code-quality API. Variable values must be strings.

```ts config.ts
async getContextListFn() {
  const response = await fetch('https://tracker.example.com/api/issues?label=agent')
  const issues = (await response.json()) as { id: number; title: string; body: string; severity: number }[]
  return issues.map((issue) => ({
    name: `issue-${issue.id}`,
    variables: { TITLE: issue.title, BODY: issue.body },
    options: { priority: issue.severity },
  }))
},
```

To keep the function in its own file, import it in `config.ts` (`import getContextListFn from './tickets.ts'`). A module path string (`getContextListFn: './tickets.ts'`) fails to load.

The function receives `codeBasePaths` (every file in the repo), `lumpVariables`, and the `discoveryBranch` being scanned, so one lump can return different work per branch. Real versions of this: [Fix what a tool reports](../examples/issue-queues.md). For ticket folders, use the [folder backlog](backlog.md) recipe instead of writing your own.

## Scan and decide: `contextMatchFn`

Called once per file and folder in the repo. Return `null` to skip, or a context to include.

```ts config.ts
contextMatchFn({ codeBasePath: { isDir, path } }) {
  if (isDir || !path.endsWith('.ts') || path.endsWith('.test.ts')) return null
  if (fs.existsSync(path.replace(/\.ts$/, '.test.ts'))) return null
  return {
    contextName: path.replaceAll('/', '_').replace(/\.ts$/, ''),
    filePathVariableName: 'SOURCE',
  }
},
```

Matches that return the same `contextName` merge into one context, so you can group several files. Each call also gets the full `codeBasePaths` list.

## Order and dependencies

| Option | Effect |
| --- | --- |
| `priority` | Lower runs first. |
| `dependsOnContexts` | Wait until every listed context is **finished** (merged), not just pushed. |

```ts tickets.ts
[
  { name: '01-schema', variables: { TICKET: 'Add the user_profile table' }, options: { priority: 1 } },
  { name: '02-api', variables: { TICKET: 'GET/PATCH /me/profile' }, options: { priority: 2, dependsOnContexts: ['01-schema'] } },
]
```

To wait on another lump, write `<otherLumpName>/<contextName>`. The `/` is only allowed there, never in a context `name`.

Path patterns cannot carry options inline. Attach them with `contextOptionsFn`, a function that receives each context and returns its options:

```ts config.ts
contextOptionsFn({ name }) {
  if (name === 'api') return { priority: 2, dependsOnContexts: ['schema'] }
},
```

## Group several per branch

`numberOfContextsPerBranch: 10` puts ten contexts on one branch, one marker commit each. The workflow runs once per context, one after the other in the same branch workspace. Use it when diffs are small and ten one-line PRs would waste review time.

Per-branch discovery (`discoveryBranch`, `discoveryBranches`) is explained in [How a run works](../start/run.md#several-branches). Every field: [Lump config](../config/lump.md).
