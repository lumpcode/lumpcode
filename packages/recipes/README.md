# @lumpcode/recipes

Plug-and-run software factories for [Lumpcode](https://www.npmjs.com/package/lumpcode). A **recipe** is a whole lump in one function call: `featureBacklog({…})` turns ticket folders in git into requirements, tests, code, and checks. The **kit** holds the smaller pieces you call from your own `workflow`: retry until your checks pass, require a file the agent must write, folder backlogs, and opening a GitHub PR after each push.

This package comes with `lumpcode`, which re-exports it. Install that and import from `'lumpcode'`; a lump then runs in any repo, worker clones included, with no `package.json`:

```bash
npm i -g lumpcode
```

Importing `@lumpcode/recipes` directly needs it installed in the project. See [Packages](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/reference/packages.md).

## A ticket backlog

One folder per ticket under `backlogItems/todo/<name>/desc.yml`. Each stage is its own PR (requirements, tests, implementation), and finished items move to `completed/`.

```ts
// .lumpcode/lumps/backlog/config.ts
import { featureBacklog, openPrPostTeardown } from 'lumpcode'

export default featureBacklog({
  configUrl: import.meta.url,
  command: 'cursor',
  primaryDiscoveryBranch: 'main',
  implValidateCommand: 'npm run build && npm test',
  postTeardownWorkspaceFn: openPrPostTeardown({ provider: 'github' }),
})
```

```yaml
# .lumpcode/lumps/backlog/backlogItems/todo/export-csv/desc.yml
# yaml-language-server: $schema=https://lumpcode.com/schemas/featureBacklogDesc.schema.json
name: export-csv
task: Add a "Download CSV" button to the orders table.
priority: 1
stages: [req, impl]
```

## Kit: retry until green

From a `workflow`, `retryUntilGreen({ session, shell, check })` runs the check, and on failure prompts the agent with the output and tries again (3 fixes by default). It returns `{ succeeded, attempts, lastCheck }` and does not throw, so the workflow decides what a red branch means: `succeeded: false` pushes it marked as failing, `push: false` holds it back.

```ts
// .lumpcode/lumps/typedExports/config.ts
import { defineConfig, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  command: 'cursor',
  contextListJson: { FILE: 'src/utils/{NAME}.ts' },
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      prompt: `Add an explicit return type to every export in @${context.variables.FILE}.`,
      check: 'npm run typecheck && npm test',
    })
    return { succeeded: green.succeeded }
  },
})
```

## What is in the box

| Recipe | Builds a lump that |
| --- | --- |
| `backlog` | works through a folder of tickets with stages you define |
| `featureBacklog` | takes each feature through requirements, tests, and implementation |
| `abstractionFinder` | files one refactor ticket per pass while the queue is under a cap |
| `abstractionBacklog` | implements those tickets with a validation loop |

| Helper | Does |
| --- | --- |
| `retryUntilGreen` | runs a check, prompts a fix with the output, checks again |
| `requireArtifact` | prompts until a file exists in the workspace |
| `mustSucceed` | returns a succeeded prompt or `shell` result, or throws with its output |
| `setTaskDone` | moves a finished item to `completed/` |
| `openPrPostTeardown` | opens a GitHub PR with `gh` after push |
| `folderBacklogContexts`, `listTodoRelativeDirs` | building blocks of the folder backlog |
| `ephemeralContextListFn` | fresh contexts every pass, for hunts and scans |
| `defaultReqPrompt`, `defaultImplPrompt`, … | the `featureBacklog` prompts, to wrap from `prompts` |

Steps versions, deprecated with steps (removed in 0.12): `featureBacklogSteps`, `backlogSteps`, `abstractionFinderSteps`, `abstractionBacklogSteps`, `retryUntilGreenSteps`, `getValidationLoopSteps` (and its alias `getRecursiveSteps`), `requireArtifactStep`, `folderSetTaskDoneStep`, and `shellCommand`.

Recipe factories need `configUrl: import.meta.url`. Every factory and helper keeps the `<V, SV>` generics of `defineConfig`, so typed preset options flow through.

## Docs

- [Recipes](https://www.lumpcode.com/docs/author/recipes): every option
- [Folder backlog](https://www.lumpcode.com/docs/author/backlog): step-by-step tutorial
- [Examples](https://www.lumpcode.com/docs/examples/overview): ticket backlogs, triage, find-then-implement, retries

## Development

From the monorepo root: `npm run build -w=@lumpcode/recipes` (after `core`, `cli-types`, `cli-utils`), then `npm run test -w=@lumpcode/recipes`.
