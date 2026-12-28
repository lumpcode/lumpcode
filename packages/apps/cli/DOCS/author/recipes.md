# Recipes

Recipes come in two layers. **Recipes** are plug-and-run factories: one function call, such as `featureBacklog({…})`, returns a whole lump config. The **kit** holds the smaller pieces you call from your own [workflow](workflows.md): retry until green, require a file, folder backlogs, opening a GitHub PR after push. Optional; a lump can use none of them.

Both come with `lumpcode`: import them from `'lumpcode'`, and they run anywhere `npm i -g lumpcode` is installed, worker clones included. Install `lumpcode` in the project (`npm i -D lumpcode`) only to pin a version. See [Packages](../reference/packages.md).

## Recipe factories

Each one returns a full lump config, so a lump can be a single call. Pass `configUrl: import.meta.url` so the recipe can find its lump folder.

| Recipe | For | Example |
| --- | --- | --- |
| `backlog` | A folder of tickets with stages you define. One stage is enough. | [Folder backlog](backlog.md) |
| `featureBacklog` | Features that go through requirements, tests, then implementation, one PR per stage. | [A feature backlog in git](../examples/backlogs.md#a-feature-backlog-in-git) |
| `abstractionFinder` | Files one new refactor ticket per pass while the queue is under a cap. | [Find, file, implement](../examples/pipelines.md#find-file-implement) |
| `abstractionBacklog` | Implements those tickets, looping on your check when you set one. | [Find, file, implement](../examples/pipelines.md#find-file-implement) |

### `featureBacklog` options

| Option | Default | Meaning |
| --- | --- | --- |
| `implValidateCommand` | none | Shell command the `impl`, `directImpl`, and `testImpl` stages loop on until it passes. Omit it and the stage only prompts. |
| `backlogItemsDir` | `<lump folder>/backlogItems` | Where `todo/` and `completed/` live. Project-root-relative; an absolute path throws. |
| `maxAttempts` | `3` | Fix prompts after the first red check. Passed to `retryUntilGreen`. |
| `primaryDiscoveryBranch` | `dev` | Your integration branch. Items without a test stage run from here. |
| `itemDiscoveryBranchPrefix` | `feature` | Items with a test stage, and tickets, run on `feature/<item>`. List `feature/*` in `primaryBranches`. |
| `prompts` | built-in | Replace the prompt of one stage (`req`, `testPlan`, `testImpl`, `impl`, `directImpl`). A string, or `({ context, lumpVariables }) => string`. Defaults are exported (`defaultImplPrompt`, …). |
| `workflows` | built-in | Replace the whole workflow of one stage (same names as `prompts`), for example to add a review by a second agent session before the checks. That stage's `prompts` entry and `implValidateCommand` no longer apply; its completion is unchanged. |

Per item, in `desc.yml`:

| Field | Meaning |
| --- | --- |
| `name`, `task` | Required. `name` matches the folder. |
| `priority` | Lower runs sooner. |
| `dependsOn` | Other item names that must be finished first. |
| `stages` | Stages, any of `req` or `manualReq`, `testPlan`, `testImpl`, `impl` or `directImpl`. Omitted: `[manualReq, testImpl, impl]`. `manualReq` waits for a `requirements.md` you write. `req` has the agent write that file. `directImpl` implements from `desc.yml` alone. `workflow` is a deprecated alias: it still runs, and warns once per item each time the list is read. Setting both fails. |
| `manual` | `true` keeps the agent away from this item. |

Big features: put tickets in `todo/<parent>/tickets/<ticket>/desc.yml`. The parent never runs a stage itself; when every ticket is done, it moves to `completed/`. A ticket waits for its parent's `dependsOn` as well as its own. Its own `dependsOn` names sibling tickets.

Editors autocomplete `desc.yml` with `# yaml-language-server: $schema=https://lumpcode.com/schemas/featureBacklogDesc.schema.json` on the first line. Generic `backlog` and `abstractionBacklog` items use `https://lumpcode.com/schemas/backlogDesc.schema.json`.

`backlog` takes the same `backlogItemsDir`. Its stages take a `workflow` function and `completion: 'keepPending' | 'moveToDone'`. `moveToDone` calls `setTaskDone` after that workflow, including when it returns `succeeded: false`.

### `abstractionFinder` and `abstractionBacklog` options

The finder runs one synthetic context per pass while the implementer's `todo/` holds fewer items than the cap. The implementer always reads `<its lump folder>/backlogItems`, so point the finder's `backlogItemsDir` there.

| Recipe | Option | Default | Meaning |
| --- | --- | --- | --- |
| `abstractionFinder` | `backlogItemsDir` | required | Project-root-relative backlog the tickets are written to. |
| `abstractionFinder` | `maxPendingAbstractions` | `5` | No new pass while `todo/` holds this many items. |
| `abstractionFinder` | `scanDirectories` | whole codebase | Folders the default prompt scans. |
| `abstractionFinder` | `utilDir` | first `scanDirectories` entry | Where the proposed util would live. |
| `abstractionFinder` | `scanCommand` | none | Shell command run before the prompt (a duplicate detector, for example). Runs before `workflow` too. |
| `abstractionFinder` | `customPrompt` | built-in | `() => string` replacing the default prompt. |
| `abstractionFinder` | `workflow` | built-in | Replaces the default prompt workflow. |
| `abstractionBacklog` | `implValidateCommand` | none | Check looped on with `retryUntilGreen` (3 fix prompts) after the implement prompt. Omit it and the stage only prompts. |
| `abstractionBacklog` | `workflow` | built-in | Replaces the default implement workflow. |

## Kit

Workflow helpers are async functions you call from a [workflow](workflows.md#the-kit).

| Helper | Use when |
| --- | --- |
| `retryUntilGreen` | Run a check. On failure, prompt the agent with the output and try again. |
| `requireArtifact` | Prompt until a file exists in the workspace. |
| `mustSucceed` | Return a succeeded shell or agent result, or throw with that result as `cause`. |
| `openPr` | In `finish`: open the pushed branch's GitHub PR with `gh` on `PATH`. Opt-in, not built into the CLI. |
| `listenPrComments` | In a [followup](followups.md#open-a-pr-and-answer-review-comments): hand each new review comment on the PR `openPr` opened to your code. |
| `listFollowups` | The project's followups, from `lumpcode followup-list --json`. Filters out contexts a followup holds: [Lumps that push nothing](followups.md#lumps-that-push-nothing). |
| `folderBacklogContexts` | Context list from `<backlogItemsDir>/todo/`. |
| `setTaskDone` | Move a finished item from `todo/` to the same path under `completed/` and stamp `completedAt`. |
| `ephemeralContextListFn` | N fresh synthetic contexts per run (hunts, one-off scans). |

```ts config.ts
import { defineConfig, fromPathTemplate, retryUntilGreen } from 'lumpcode'

export default defineConfig({
  agent: { command: 'claude-code' },
  contexts: fromPathTemplate({ TICKET: 'tickets/{NAME}.md' }),
  async workflow({ context, agent, shell }) {
    const session = await agent.session()
    const green = await retryUntilGreen({
      session,
      shell,
      check: 'npm test',
      prompt: `Implement the ticket in @${context.variables.TICKET}.`,
    })
    return {
      succeeded: green.succeeded,
      message: green.succeeded ? 'Tests passed.' : 'Tests still failing.',
    }
  },
})
```

`maxAttempts` is how many fix prompts follow a red check (default 3). A check that stays red returns `{ succeeded: false }` and does not throw, so the workflow decides: return it as is to push the branch marked failing, or return `push: false` to hold it back. `fixPrompt: (failed, attempt) => string` replaces the default fix prompt. `requireArtifact` prompts at most twice by default (`Write <path>. It is missing.`).

## Open a pull request after push

Lumpcode stops at `git push`. To also open a GitHub PR for each pushed branch, call `openPr` from the lump's `finish`:

```ts config.ts
import { featureBacklog, openPr } from 'lumpcode'

export default featureBacklog({
  configUrl: import.meta.url,
  agent: { command: 'claude-code' },
  async finish({ branch, contexts, workspacePath, signal }) {
    if (branch === undefined) return // nothing pushed (always the case on a laptop run)
    return openPr({ provider: 'github', branch, contexts, workspacePath, signal })
  },
})
```

It needs `gh` on `PATH`, logged in. It returns the open PR when there is one, retries provider failures, and never throws: it returns `{ succeeded: false, error }` instead. Its result reaches `followup` as `finishResult`. Works the same with plain `defineConfig`.

The default title names the pushed contexts (`LUMP: <lumpName> - <names>`). The body has one `### <name>` section per context that returned a `message`, pushed or not, then a `### Not pushed (still toDo)` list of the contexts that returned `push: false`. With neither, the body is `LUMP contexts: <names>`. A pushed context that did not succeed opens the PR as a draft. Pass `draftOnFailure: false` to leave it ready for review. `title` and `body` may be functions of `{ branch, contexts }`. All options: [Open a PR and answer review comments](followups.md#open-a-pr-and-answer-review-comments).

## `defineConfig` generics

Recipes and kit helpers that carry variables keep the same `<V, RV, CV>` defaults as `defineConfig`. Untyped `featureBacklog({ … })` stays valid. Pass explicit type args when you refine preset option bags.
