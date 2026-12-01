# Requirements: This repo's lumps as workflows

| Field | Value |
| --- | --- |
| **Backlog** | `repo-lumps-workflow` · priority **16** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `workflow-api` (all five tickets, merged in #464), `repo-templates` |
| **Contract** | `backlogItems/completed/workflow-api/requirements.md` (workflow, agent, shell, kit). This file does not restate those types. |
| **Packages** | This repo's `.lumpcode/` (lumps, helpers), `scripts/` (tests), `.agents/memory/domain/repo-lumps.md`. `@lumpcode/core`, `@lumpcode/cli`, `@lumpcode/recipes`, `cli-utils`, `cli-types`, the template's merge logic, docs and the website stay unchanged. |

## Problem statement and motivation

The workflow API is merged. `backlog`, `qol`, `bugfixes`, `docs`, `abstractionFinder` and `abstractionImplementer` already run on the workflow recipes, but seven hand-written lumps still use the API that 0.11.0 demotes to "Advanced: steps". This repo is the first place a reader looks for real lumps, so it must read workflow first before `workflow-first-docs-and-website` and `release-0-11-0` point at it.

1. `autoTriage`, `polisher`, `writer` and `trimmer` loop with `retryUntilGreenSteps` (`maxIterations`, `fixSteps`, `pushOnValidationFailure`), the exact construct the workflow API replaces.
2. `bugHunter` uses `steps: [{ promptFn }]`, `presetSmoke` uses `prompt` with `@{README}` templating, and `ideasToBacklog` uses a `commandFn` step that returns `null` and writes with `console.log`.
3. Every lump except the four lanes repeats `command: 'cursor'`, `registerCommands` (now a warning on workflow lumps), and `openPrPostTeardown({ provider: 'github' })` instead of using `.lumpcode/templates/main.ts`.
4. `polisher`, `writer` and `trimmer` are three copies of one shape (skill prompt, `explanation.md`, check, PR body from the note), and `ideasToBacklog` copies `BACKLOG_LANES`, `laneTodoDir`, `isUnblockedIdea` and `utcDateContextName` from `helpers/workerQueue.ts`.
5. A red `polisher` or `trimmer` check pushes a normal PR today. With `succeeded: false` it becomes a draft through the template's `openPrPostTeardown`.

## Goals

1. Every lump under `.lumpcode/lumps/` is a `workflow` lump: `lump-plan --json` reports `run: 'workflow'` and no warnings for each.
2. No repo lump sets `steps` or `prompt`, or imports a `…Steps` / `…Step` export.
3. Every lump except `ideasToBacklog` default-exports the template's `defineLump`, and sets `command`, `lumpVariables.model` or `postTeardownWorkspaceFn` only where it differs from the template.
4. Loops and checks use the workflow kit: `retryUntilGreen`, `requireArtifact`, `mustSucceed`.
5. Each lump resolves the same contexts as before, keeps its model, concurrency, discovery branch, `disabled` and history settings, and keeps its push and PR outcome, except the draft PR in problem 5.
6. Shared lump code lives in `.lumpcode/helpers/` (or the template), with one owner per concern.

## Non-goals

- Any change under `packages/`, including recipes, kit, CLI and the website. If a lump needs something the kit lacks, it is written in the lump or a helper.
- Changing the template's constants or merge (`.lumpcode/templates/main.ts`), or adding a second template.
- Changing which lumps the daemon runs (`.lumpcode/daemons/main.json`), or any lump's model.
- Changing the skills the prompts point at, beyond the one wording fix in `autoTriage` below.
- Operator docs, the website, `llms.txt` (`workflow-first-docs-and-website`).
- Rewriting `launchIdeasCloudAgent.ts` beyond its shared-helper imports.
- Converting `.lumpcode/helpers/manualReqTodo.mjs` to TypeScript.

## User stories / use cases

1. As a reader of this repo, I open any `.lumpcode/lumps/<name>/config.ts` and see `defineLump({ getContextListFn, async workflow({ agent, shell }) { … } })`, so I can copy it.
2. As an operator, `lumpcode lump-plan <name>` for every repo lump prints `run: workflow`, the same contexts as before, and no `registerCommands` warning.
3. As a maintainer, `polisher`, `writer` and `trimmer` differ only by skill, check and note path, so a fourth note-based lump is one helper call.
4. As a reviewer, a `polisher` or `trimmer` run whose build stays red reaches me as a draft PR whose body is the explanation note.
5. As the worker, `autoTriage` still never pushes a run that touched a `manualReq` todo, and `bugHunter` still fails a context whose agent call failed.

## Proposed behavior and UX

No new command or flag. Operator-visible checks: `lumpcode lump-plan <name>` (text and `--json`) and the outcome of a run.

### Per-lump contract

"Template" means `defineLump` from `.lumpcode/templates/main.ts`: `command: 'cursor'`, model `grok-4.7-high` unless the lump sets one, `prepareWorktree`, `openPrPostTeardown({ provider: 'github' })`. Every lump drops `registerCommands`. A lump drops `timeoutMillis` when it equals the 2 hour workflow default and keeps it otherwise.

| Lump | Wrapper | Kept on the config | Workflow |
| --- | --- | --- | --- |
| `backlog`, `qol`, `bugfixes`, `docs` | template (unchanged) | everything except `registerCommands` | unchanged (recipe) |
| `abstractionFinder` | template around `abstractionFinder(…)` | `configUrl`, `maxPendingAbstractions`, `scanDirectories`, `backlogItemsDir`, `discoveryBranch`, concurrency `1`, `scanCommand`, its `workflow` | unchanged. Drops `command`, `lumpVariables`, `postTeardownWorkspaceFn`, the `openPrPostTeardown` import. |
| `abstractionImplementer` | template around `abstractionBacklog(…)` (no spread, no `satisfies`) | `baseBranch`, `configUrl`, concurrency `1`, `verbose`, `keepHistory`, `discoveryBranch` | unchanged. Drops `command`, `lumpVariables`, `postTeardownWorkspaceFn`. |
| `autoTriage` | template | `discoveryBranch`, concurrency `1`, `verbose`, `keepHistory`, model `claude-opus-5-5-high`, `getContextListFn` | see below |
| `bugHunter` | template | same, model `grok-4.7-xhigh` | see below |
| `polisher`, `trimmer`, `writer` | template | same, model `grok-4.7-xhigh`, `disabled` as today (`polisher` and `writer` `true`), `ephemeralContextListFn({ variables: { EXPLANATION } })` | `explanationWorkflow` (below). No `postTeardownWorkspaceFn`: the template's PR opener applies. |
| `presetSmoke` | template | model `'auto'`, `getContextListFn`, `verbose`, `keepHistory`, `disabled` as today | see below. The file-level `command` constant stays and is passed to `agent.session`. |
| `ideasToBacklog` | `defineConfig` (exception) | everything except `steps` | see below |

`ideasToBacklog` stays off the template: its Cursor cloud agent opens the PR on the same `lump/ideasToBacklog/<date>` branch (`autoCreatePR`), so the template's `openPrPostTeardown` would open a second one, and the lump runs no local agent.

### Workflows

| Lump | Workflow | Result |
| --- | --- | --- |
| `autoTriage` | One `agent.session()`. `mustSucceed` on the skill prompt (today's text, with "whose workflow contains manualReq" now "whose stages contain manualReq"). Then `retryUntilGreen({ session, shell, check: 'node .lumpcode/helpers/manualReqTodo.mjs', maxAttempts: 2 })` with the default fix prompt. | Green: `{ message: 'Triaged ideas for <date>.' }`. Red: `{ push: false, message: 'A manualReq todo was changed; not pushed.' }`. |
| `bugHunter` | `mustSucceed(await agent.prompt(<today's text>))`. | `{ message: 'Filed bugs for <date>.' }` |
| `polisher`, `trimmer`, `writer` | `explanationWorkflow` with the table below. | see `explanationWorkflow` |
| `presetSmoke` | `agent.session(command)`, `mustSucceed` on today's prompt with `@{README}` rendered from `context.variables.README`, then `requireArtifact({ path: 'OVERVIEW.md' })`. | `{ succeeded, message: 'Wrote OVERVIEW.md.' }` or `'Missing OVERVIEW.md.'` |
| `ideasToBacklog` | Calls `launchIdeasToBacklogCloudAgent({ cwd: workspacePath, projectRoot, contextName: context.name })`. Today's two `console.log` lines go through `log(…)`. No `agent` or `shell` call. | `{ message: <the same line> }` |

`maxAttempts: 2` is today's `maxIterations: 2` (two fixes after the first check, three checks at most). `mustSucceed` keeps today's behavior that a failed agent call fails the context with no push.

### `explanationWorkflow` (`.lumpcode/helpers/explanationWorkflow.ts`)

Owner of the note-based lump shape. Replaces `.lumpcode/helpers/explanationPrBody.ts`, which is deleted.

```ts
explanationWorkflow<V extends LumpVariables, SV extends StepVariables>(input: {
  skill: string;            // '.agents/skills/polisher/SKILL.md'
  path: string;             // the explanation note, relative to the workspace
  task: string;             // the line after "Follow @<skill>", e.g. 'make the one change it describes'
  extraReading?: string[];  // writer: the two writing memory files, as today
  check?: string;           // omitted: no build check
  maxAttempts?: number;     // default 2
}): WorkflowFn<V, SV>
```

| Step | Behavior |
| --- | --- |
| 1 | One `agent.session()`. `mustSucceed` on today's prompt text, built from `skill`, `extraReading`, `path` and `task`. |
| 2 | `requireArtifact({ path })` with the default prompt. Missing: return `{ succeeded: false, message: 'Missing <path>.' }` and skip the check. |
| 3 | With `check`: `retryUntilGreen({ session, shell, check, maxAttempts })` whose `fixPrompt` is today's text: `The verification step failed. Stay inside @<skill> and fix the failure without widening the change.`, a blank line, `Verification output:`, a blank line, then the output or `(no output)`. |
| 4 | Return `{ succeeded: <check green, or true without a check>, message: <the note, trimmed> }`. An empty note gives `See \`<path>\`.` (today's fallback). |

| Lump | `task` | `check` | `extraReading` |
| --- | --- | --- | --- |
| `polisher` | `make the one change it describes` | `npm run build && npm run check-types` | — |
| `trimmer` | `make the one removal it describes` | `npm run build && npm run check-types` | — |
| `writer` | `make the one wording change it describes` | none | `.agents/memory/writing/docs.md`, `.agents/memory/writing/website.md` |

The PR body becomes the template's default, `### <context name>` then the note, and the PR is a draft when `succeeded` is false.

### Shared queue helpers (`.lumpcode/helpers/workerQueue.ts`)

Owner of `BACKLOG_LANES`, `laneTodoDir`, `isUnblockedIdea` (now exported) and `utcDateContextName`. `ideasToBacklog/config.ts` and `ideasToBacklog/launchIdeasCloudAgent.ts` import them and keep no copy. `ideasToBacklog` keeps its own disable rule (every lane has more than 3 todo directories, any directory counts) in its config, because it differs from `LANE_TODO_CAP`.

## Technical approach

| Step | Where | What |
| --- | --- | --- |
| 1 | `.lumpcode/helpers/workerQueue.ts` | Export `isUnblockedIdea`. Nothing else moves in. |
| 2 | `.lumpcode/helpers/explanationWorkflow.ts` | Add the helper above. Delete `explanationPrBody.ts`. |
| 3 | `.lumpcode/lumps/{polisher,trimmer,writer}/config.ts` | Template plus `workflow: explanationWorkflow({ … })`. |
| 4 | `.lumpcode/lumps/{autoTriage,bugHunter,presetSmoke}/config.ts` | Template plus the workflows above. |
| 5 | `.lumpcode/lumps/ideasToBacklog/` | `config.ts` gets the workflow and imports from `workerQueue`. `launchIdeasCloudAgent.ts` imports `utcDateContextName` from it and keeps the rest. |
| 6 | `.lumpcode/lumps/{abstractionFinder,abstractionImplementer}/config.ts` | Wrap in the template, drop the duplicated fields. |
| 7 | `.lumpcode/lumps/{backlog,qol,bugfixes,docs}/config.ts` | Drop `registerCommands`. |
| 8 | `.lumpcode/lumps/presetSmoke/testconfig.ts` | Delete. It is a steps example that no lump loads. |
| 9 | `.agents/memory/domain/repo-lumps.md` | Rewrite for the state after this item (see Docs updates). |

Ownership: the template owns command, default model, worktree preparation and PR opening; `explanationWorkflow` owns the note-based shape; `workerQueue.ts` owns lane and idea helpers; `learningsPrompts.ts` stays the owner of the learnings addendum. No lump re-implements any of these.

## Testing strategy

| Level | Test | Proves |
| --- | --- | --- |
| Unit | `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts` (extend) | Every lump under `.lumpcode/lumps/` plans, with `run: 'workflow'` and no `warnings`. |
| Unit | `scripts/explanation-workflow.unit.test.mjs` (new, `npm run test:scripts`, temp dir under `os.tmpdir()`, fake `agent` and `shell`) | Prompt text per lump; missing note returns `succeeded: false` and skips the check; green check; red after 2 fixes with today's fix prompt and `(no output)`; no check for `writer`; message is the note or the fallback; a failed first prompt throws. |
| Unit | `scripts/repo-template.unit.test.mjs` | Unchanged; must stay green. |
| Unit | `scripts/manual-req-todo.unit.test.mjs` | Unchanged; must stay green. |
| Manual | `lumpcode lump-plan <name> --contexts` before and after, per lump | Same context names (shape for timestamp and date names) and variables. |
| CI | `npm run check-types` | `.lumpcode` typechecks with the new helper and configs. |

## Docs updates

| Document | Change |
| --- | --- |
| `.agents/memory/domain/repo-lumps.md` | Every lump is a workflow on the template, except `ideasToBacklog` (and why). `polisher` / `writer` / `trimmer` use `explanationWorkflow`; PR body is the note, draft when red. Remove entries for lumps that no longer exist (`todoStackPrds`, `v0.0.7`–`v0.0.9`, `findAbstraction`) and the steps-era wording (`retryUntilGreen` steps, `registerCommands`). |

## Acceptance criteria

1. `lump-plan --json` for every lump under `.lumpcode/lumps/` succeeds with `run: 'workflow'` and no `warnings`.
2. No file under `.lumpcode/lumps/` contains `steps:`, `prompt:` as a config field, `registerCommands`, or an import of a name ending in `Steps` or `Step`. `presetSmoke/testconfig.ts` and `helpers/explanationPrBody.ts` are gone.
3. Every lump except `ideasToBacklog` default-exports `defineLump(…)`. None sets `command: 'cursor'`, `model: 'grok-4.7-high'` or `openPrPostTeardown` itself. `ideasToBacklog` has no PR opener.
4. Each lump's `lump-plan --contexts` matches its output from before this item (names by shape where they contain a date or timestamp), and model, concurrency, `discoveryBranch`, `baseBranch`, `disabled`, `verbose`, `keepHistory` and the 4 hour `backlog` timeout are unchanged.
5. `autoTriage` with a red `manualReqTodo.mjs` after two fixes does not push and leaves the context `toDo`.
6. `polisher` / `trimmer` with a red check after two fixes push, and the PR is a draft whose body contains the note. With a green check the PR is normal.
7. `bugHunter`, `presetSmoke`, `autoTriage` and the explanation lumps fail the context with no push when their first agent call fails.
8. `BACKLOG_LANES`, `laneTodoDir`, `isUnblockedIdea` and `utcDateContextName` are defined only in `.lumpcode/helpers/workerQueue.ts`.
9. `npm run check-types`, `npm run test:scripts` and the CLI `lump-plan` tests pass. No file under `packages/` changes.
