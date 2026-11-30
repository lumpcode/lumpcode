# Requirements: Repo lumps as workflows

| Field | Value |
| --- | --- |
| **Backlog** | `repo-lumps-workflow` · priority **16** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | `workflow-api-recipes`, `repo-templates` (both landed) |
| **Packages** | This repo's `.lumpcode/` and `.agents/memory/domain/repo-lumps.md`. `@lumpcode/cli`, `@lumpcode/core`, `@lumpcode/recipes`, `@lumpcode/cli-utils`, and the website stay unchanged. |

## Problem statement and motivation

`backlog`, `qol`, `bugfixes`, and `docs` already call `.lumpcode/templates/main.ts` `defineLump` around a workflow recipe. The other hand-written lumps are still the steps API: `steps`, `retryUntilGreenSteps`, or a top-level `prompt`. A reader who copies this repo does not see one way to write a lump.

1. `autoTriage`, `polisher`, `writer`, `trimmer`, `bugHunter`, `ideasToBacklog`, and `presetSmoke` set `steps` or `prompt`. `presetSmoke/testconfig.ts` is a second, unused steps config.
2. `abstractionFinder` and `abstractionImplementer` already get a `workflow` from their recipes, but they still inline `command`, `model`, `openPrPostTeardown`, and `registerCommands` instead of `defineLump`.
3. `ideasToBacklog/launchIdeasCloudAgent.ts` sits beside the lump config, and it exports a second `utcDateContextName` that `.lumpcode/helpers/workerQueue.ts` already owns.
4. `.agents/memory/domain/repo-lumps.md` still describes the steps-shaped lumps and calls the finder `findAbstraction`.

## Goals

1. Each named lump default-exports `defineLump` around one `workflow` function. None of them sets `steps`, `prompt`, or `registerCommands`, and none imports a `…Steps` export.
2. Loops use the workflow kit. `retryUntilGreen` replaces `retryUntilGreenSteps`. `requireArtifact` replaces a file-only `test -f` loop. `mustSucceed` replaces `pushOnValidationFailure: false`.
3. `lumpcode lump-plan <name> --contexts` lists the same contexts as today: same names where the name is not a clock, same variable keys and values, same gate.
4. Shared TypeScript lives in `.lumpcode/templates/` or `.lumpcode/helpers/`. Each rewritten lump directory keeps a single `config.ts`.
5. `.agents/memory/domain/repo-lumps.md` describes these lumps as workflows wrapped in the template.

## Non-goals

- Editing `backlog`, `qol`, `bugfixes`, or `docs`. They already use `defineLump` and the workflow recipes. Leave their `registerCommands` as it is.
- Changing `@lumpcode/recipes`, the kit, the CLI, the website, or the install prompt. `workflow-first-docs-and-website` owns the public docs.
- Adding `implValidateCommand` to `abstractionImplementer`, or changing a skill, a context gate, a todo cap, or `explanation.md`.
- A second template file, a shared prompt factory, or a new helper for one lump's prompt text.
- Daemon include and exclude lists, `project.json`, and `local.json`.
- Editing this item's `desc.yml`.

## User stories / use cases

1. As a maintainer, I open any lump under `.lumpcode/lumps/` and see `defineLump` plus one `workflow`, or a workflow recipe wrapped the same way.
2. As an operator, `lumpcode lump-plan <name> --contexts` for each lump below still lists the same contexts and variables.
3. As the auto-triage worker, a `manualReq` todo that stays changed fails the run with no commit and no push.
4. As the polisher, writer, or trimmer worker, the PR body is still `explanation.md`, and a red check still pushes, as a draft.
5. As the ideas worker, the cloud agent still launches on the lump branch and is still the only PR opener.
6. As someone smoke-testing a preset, I change the `command` const and `model: 'auto'` on `presetSmoke`, and those win over the template.

## Proposed behavior and UX

No new command, flag, or message. The operator check is `lumpcode lump-plan <name> --contexts`. After the rewrite, `lump-plan` reports `run: workflow` for every lump in this table. `--prompts` no longer expands steps, because a workflow has none. That is the plan shape, not a context change.

`defineLump` is unchanged. Caller `command` wins. Caller `lumpVariables` keys win, including `model`. Caller `postTeardownWorkspaceFn` wins over the template's `openPrPostTeardown({ provider: 'github' })`. A workflow that sets `registerCommands` logs `registerCommands is not needed with workflow; presets load on first use.` These lumps omit it.

| Lump | `model` | PR after push | `timeoutMillis` |
| --- | --- | --- | --- |
| `autoTriage` | `claude-opus-5-5-high` (override) | template default | keep 2 hours |
| `polisher`, `writer`, `trimmer` | `grok-4.7-xhigh` (override) | `explanationPrBody(EXPLANATION)` | keep 2 hours |
| `bugHunter` | `grok-4.7-xhigh` (override) | template default | keep 2 hours |
| `abstractionFinder`, `abstractionImplementer` | template `grok-4.7-high` (omit `lumpVariables`) | template default | omit (already the workflow default, 2 hours) |
| `presetSmoke` | `auto` (override) | template default | `30 * 60 * 1000` (the steps default this lump has today) |
| `ideasToBacklog` | template default, unused | none. `postTeardownWorkspaceFn` returns void | `30 * 60 * 1000` |

`presetSmoke` keeps `const command = 'cursor'` and passes `command`, so swapping the tag still overrides the template. Every other lump omits `command` and gets `cursor`.

Keep `discoveryBranch: 'dev'`, `maximumNumberOfConcurrentBranches: 1`, `verbose: true`, and `keepHistory: true` where the config sets them today. `presetSmoke` still omits `discoveryBranch`. Keep `disabled` as it is today: `polisher` and `writer` are `true`, `presetSmoke` is `false`, `trimmer` and the others omit it, `ideasToBacklog` stays `disabled: allLanesOverTodoCap`. Replace the `presetSmoke` comment so it matches the value: the lump is enabled, and `disabled: true` keeps it off a daemon.

Context sources stay. Do not replace them with a workflow-local list.

| Lump | Context source that stays |
| --- | --- |
| `autoTriage` | `shouldRunAutoTriage`, then one context named `utcDateContextName()` with `CONTEXT_DATE` and `IDEAS_FILE: 'IDEAS.yaml'` |
| `bugHunter` | `shouldRunBugHunter`, then one context named `utcDateContextName()` with `CONTEXT_DATE` |
| `ideasToBacklog` | same gate (unblocked idea, disabled when every lane has more than 3 todo dirs), one context with `IDEAS_FILE` and `CONTEXT_DATE`. Date name comes from `workerQueue`'s `utcDateContextName` |
| `polisher`, `writer`, `trimmer` | `ephemeralContextListFn({ variables: { EXPLANATION } })` with the same path |
| `presetSmoke` | one context `overview-${Date.now()}` with `README: 'README.md'` |
| `abstractionFinder`, `abstractionImplementer` | the recipe's list. Same `configUrl`, dirs, caps, and `scanCommand` |

Ephemeral names and `overview-<milliseconds>` stay clock-based. Sameness is the naming rule and the variables, not a frozen timestamp. Date lumps match on the same UTC day when the gate result matches.

### Workflow kit

Import from `@lumpcode/recipes`. Counts match today's `retryUntilGreenSteps({ maxIterations: 2 })`: one work prompt, then at most two fix rounds.

```ts
retryUntilGreen({
  session: AgentSession,
  shell: Shell,
  check: string | CommandDescriptor,
  prompt?: string,          // the work prompt, before the first check
  maxAttempts?: number,     // fix rounds after a red check. These lumps pass 2, not the default 3
  fixPrompt?: (failed: ShellResult, attempt: number) => string,
}) => Promise<{ succeeded: boolean; attempts: number; lastCheck: ShellResult }>

requireArtifact({
  session: AgentSession,
  workspacePath: string,
  path: string,             // relative to workspacePath
  maxAttempts?: number,     // writer passes 2
}) => Promise<{ succeeded: boolean; path: string }>

mustSucceed(result: ShellResult | AgentResult, message?: string) => result
// throws when result.succeeded is false. The engine then records failure and does not push.
```

`session.prompt` does not expand `@{VAR}`. The preset smoke prompt inlines `context.variables.README`. Other lumps already interpolate with a template string. `@path` mentions stay literal so the agent can open the file.

A red `retryUntilGreen` or `requireArtifact` on `polisher`, `writer`, and `trimmer` returns `{ succeeded: false }` and omits `push`, so the branch still pushes and the template opens a draft. That is the workflow-recipe outcome. Today's steps loop reported that same red walk as success and opened a normal PR. Success returns omit `message`, so a green default PR body stays `LUMP contexts: <label>`.

### Per lump

Each `workflow` destructures the fields it uses (`agent`, `shell`, `context`, `workspacePath`, `projectRoot`, `log`). One session from `agent.session()` with no command argument (the lump command).

**autoTriage.** `retryUntilGreen` with `maxAttempts: 2`, the default fix prompt, and check `node .lumpcode/helpers/manualReqTodo.mjs`. The work prompt is:

```text
Follow @.agents/skills/auto-triage/SKILL.md
Context date: <CONTEXT_DATE>
Ideas file: @<IDEAS_FILE>

Decide on your own. Do not ask the operator. File the items, then stop.
Leave every todo whose workflow contains manualReq untouched.
```

Then `mustSucceed(loop.lastCheck, 'A manualReq todo was changed.')`. Green returns `{ succeeded: true }`. Red throws, so there is no commit and no push.

**polisher and trimmer.** `retryUntilGreen` with `maxAttempts: 2` and check `test -f <EXPLANATION> && npm run build && npm run check-types`. One shell string, so a missing note and a red build share the same two fix rounds. `fixPrompt` ignores `attempt` and uses this text, with `failed.output` or `(no output)` when the output is empty:

```text
The verification step failed. Stay inside @.agents/skills/<polisher|trimmer>/SKILL.md and fix the failure without widening the change.

Verification output:

<output>
```

Work prompt:

```text
Follow @.agents/skills/<polisher|trimmer>/SKILL.md
Write the review note to @<EXPLANATION> and make the one <change|removal> it describes.
```

Polisher says "change". Trimmer says "removal". Return `{ succeeded: loop.succeeded }`.

**writer.** Skill prompt, then `requireArtifact` on `.lumpcode/lumps/writer/explanation.md` with `maxAttempts: 2` and the helper's default prompt. No `test -f` and no build. Return `{ succeeded: artifact.succeeded }`.

```text
Follow @.agents/skills/writer/SKILL.md
Read @.agents/memory/writing/docs.md and @.agents/memory/writing/website.md before you edit.
Write the review note to @<EXPLANATION> and make the one wording change it describes.
```

**bugHunter.** One prompt, then `{ succeeded: true }`. No kit helper.

```text
Follow @.agents/skills/bug-hunter/SKILL.md
Context date: <CONTEXT_DATE>

File the bugs you can show. Do not fix them in this run.
```

**presetSmoke.** One prompt, then `{ succeeded: true }`. The sentence is today's string with the `README` variable inlined: read that file, write `OVERVIEW.md` at the project root.

**ideasToBacklog.** No `agent` call. Call `launchIdeasToBacklogCloudAgent({ cwd: workspacePath, projectRoot, contextName: context.name })`. `log` the same two sentences as today's `console.log`: the `reason` when `launched` is false, otherwise `Launched cloud agent on <branchName> (continue in Cursor Agents)`, each prefixed with `[ideasToBacklog] `. Return `{ succeeded: true }` in both cases. Do not catch. A missing API key still throws and the run does not push. The void teardown is what keeps the template from opening a second PR. The cloud agent still has `autoCreatePR: true`.

**abstractionFinder.** Keep the recipe options that affect the scan and the list: `configUrl`, `maxPendingAbstractions: 1`, `scanDirectories`, `backlogItemsDir`, `scanCommand`, `discoveryBranch`, concurrency. Keep the `workflow` override that prompts and returns `{ succeeded: true }`. The recipe still runs `scanCommand` through `shell` and still ignores a non-zero scan. Do not wrap that scan in `mustSucceed`.

**abstractionImplementer.** `defineLump(abstractionBacklog({ ... }))` with the options that stay (`configUrl`, `baseBranch`, `discoveryBranch`, concurrency, `verbose`, `keepHistory`). Do not pass `workflow` or `implValidateCommand`. The recipe's default workflow stays: one implementation prompt, no check, `{ succeeded: true, message: 'Checks passed.' }`. Drop the `{ ...recipe } satisfies LumpJsConfig` wrapper.

## Technical approach

Owner of command, model default, env copy, `npm ci`, and GitHub PR opening: `.lumpcode/templates/main.ts`. These configs call `defineLump` and do not restate a field the table says to omit. Owner of the date-context name and the auto-triage and bug-hunter gates: `.lumpcode/helpers/workerQueue.ts`. Owner of the explanation PR body: `.lumpcode/helpers/explanationPrBody.ts`. Owner of the cloud-agent launch: `.lumpcode/helpers/launchIdeasCloudAgent.ts`, called only from `ideasToBacklog/config.ts`. The ideas gate (lane cap 3, unblocked-idea filter) stays in that config. It is not the same rule as `workerQueue`.

| Step | Where | What |
| --- | --- | --- |
| 1 | `.lumpcode/helpers/launchIdeasCloudAgent.ts` | Move `ideasToBacklog/launchIdeasCloudAgent.ts` here. Drop its `utcDateContextName`. Keep `launchIdeasToBacklogCloudAgent`, `IDEAS_FILE`, and the branch-name helpers. |
| 2 | The seven steps configs | Replace `defineConfig` and `steps` / `prompt` with `defineLump` and the workflow in the per-lump section. Drop `openPrPostTeardown` except the explanation-body calls. Drop `registerCommands`. |
| 3 | `abstractionFinder/config.ts`, `abstractionImplementer/config.ts` | Wrap the existing recipe call in `defineLump`. Drop `command`, `lumpVariables`, `postTeardownWorkspaceFn`, `registerCommands`, and the unused `openPrPostTeardown` import. |
| 4 | `presetSmoke/testconfig.ts` | Delete. Nothing imports it. |
| 5 | `.agents/memory/domain/repo-lumps.md` | The docs table below. |

No `package.json` or `tsconfig.json` edit. `helpers/**/*.ts` is already in the program.

## Docs updates

Public docs and the website stay as they are.

| Document | Change |
| --- | --- |
| `.agents/memory/domain/repo-lumps.md` | `autoTriage`, `bugHunter`, `polisher`, `writer`, `trimmer`, `ideasToBacklog`, and `presetSmoke` are `workflow` functions inside `defineLump`. Name the finder `abstractionFinder` and the implementer `abstractionImplementer`, both wrapped in `defineLump`. `presetSmoke` is enabled (`disabled: false`) with a swappable `command` and `model: 'auto'`. The shared-code sentence includes `.lumpcode/templates/` and `.lumpcode/helpers/`. Leave the `todoStackPrds` and version-folder bullets alone. |

## Acceptance criteria

1. `autoTriage`, `polisher`, `writer`, `trimmer`, `bugHunter`, `ideasToBacklog`, `presetSmoke`, `abstractionFinder`, and `abstractionImplementer` default-export `defineLump(...)`. None sets `steps`, `prompt`, or `registerCommands`. None imports `retryUntilGreenSteps`, `requireArtifactStep`, or another `…Steps` export.
2. No `.ts` file under `.lumpcode/lumps/` sets `steps` or `prompt`, and none imports a `…Steps` symbol. `presetSmoke/testconfig.ts` is gone. The only `.ts` file in each rewritten lump directory is `config.ts`.
3. `autoTriage`, `polisher`, and `trimmer` call `retryUntilGreen` with `maxAttempts: 2` and the checks and prompts above. `writer` calls `requireArtifact` with `maxAttempts: 2` and does not shell out to `test -f`. `autoTriage` calls `mustSucceed` on the check result so a red finish throws and does not push.
4. `polisher`, `writer`, and `trimmer` still pass `explanationPrBody` for that lump's `explanation.md`. A red check returns `succeeded: false` and omits `push`.
5. `ideasToBacklog` calls `launchIdeasToBacklogCloudAgent` from `.lumpcode/helpers/launchIdeasCloudAgent.ts`, logs the same two sentences through `log`, and sets a void `postTeardownWorkspaceFn`. `utcDateContextName` is exported only from `workerQueue.ts`.
6. `abstractionFinder` still passes `maxPendingAbstractions: 1`, the same `scanDirectories`, `backlogItemsDir`, and `scanCommand`, and the same prompt override. `abstractionImplementer` still passes no `implValidateCommand`.
7. Models, timeouts, `disabled`, concurrency, and `discoveryBranch` match the tables. Only `presetSmoke` passes `command`.
8. `lumpcode lump-plan <name> --contexts` for each lump lists the same context names (clock names aside), variable keys, and variable values as before this change, including an empty list when that lump's gate is closed. `backlog`, `qol`, `bugfixes`, and `docs` are byte-for-byte unchanged.
9. `.agents/memory/domain/repo-lumps.md` matches the docs table. No file under `packages/` changes. This item's `desc.yml` stays as it is.
