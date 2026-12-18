# Learnings

## Expected

`desc.yml`, `requirements.md`, `expect-test.yml` and `expect.yml` (no `testPlan.md`). For the testImpl stage, `expect-test.yml` asks for tests that are skipped until the impl:

- `packages/apps/website/app/utils/docsLinks.unit.test.ts` (new, about +70): every relative `.md` link between `DOCS/*/*.md` pages resolves to a file, and its `#anchor` to a heading (`slugify` from `renderMarkdown.ts`). Every `lumpcode.com/docs/<section>/<page>[#anchor]` in the non-test `.ts` files of `packages/apps/cli/src`, `packages/core/src` and `packages/recipes/src` resolves the same way.
- `seo/installPromptDryRun.unit.test.ts` (-10 / +1): remove the `postSetupWorkspace*` cases.
- `seo/installPrompt.unit.test.ts` (-3 / +4): the prompt and the skill section show `agent`, `contexts` and `fromPathTemplate`, and no `postSetupWorkspaceFn`, top-level `command` or `contextListJson`.

For the impl stage, `expect.yml` lists about 55 files and changes no product code:

- **DOCS.** `config/lump.md` lists exactly the parent's lean fields. Every snippet uses `contexts` (written before `workflow`), `agent` and per-context `push`.
- **Canonical sections.** Each goal 3 topic gets one: contexts, agent and typed prompt options, what goes where, `once`, per-context push, the PR body, presets per CLI version.
- **Migration.** `migrate-0-12` gets `## The lean lump config`, with a before / after per removed field and the agent-prompt item.
- **Types and advanced.** `types.md` and `advanced.md` describe the lean shapes and the branch order.
- **Website.** The install prompt takes the repo template's shape (`TEMPLATE_AGENT`, `C = typeof COMMAND`). `site.ts` and the `llms.txt` facts use the lean config.
- **Skill, READMEs, memory.** The `lumpcode` skill and its assets (`context-list-json` becomes `path-template`), the six READMEs, root `AGENTS.md` and `.agents/memory` follow. The goal-2 grep finds nothing outside the migration pages.

## Landed

### testImpl stage

This stage's marker commit does not exist yet. Working tree:

- `packages/apps/website/app/utils/docsLinks.unit.test.ts` (new, 105 lines, `describe.skip` marked `// docs (lean-api): unskip in the impl stage.`). It has three cases:
  - Relative DOCS links: fenced code is skipped; heading ids are built the way `renderMarkdown` builds them, with the `-2` suffix on repeats.
  - `lumpcode.com/docs/...` URLs in source.
  - The canonical sections of goal 3 plus `reference/migrate-0-12.md#the-lean-lump-config` exist.
- `packages/apps/website/seo/installPrompt.unit.test.ts` (+23 / -2):
  - `'postSetupWorkspaceFn'` is removed from the required markers of the prompt and of the skill section.
  - Two new `it.skip` cases (prompt, skill): `agent: { ...TEMPLATE_AGENT, ...config.agent }`, `contexts: fromPathTemplate(` / `fromPathTemplate(`, and none of `postSetupWorkspace`, `contextListJson`, `getContextListFn` (the skill also excludes `contextMatchFn`). A new `lumpBlocks` helper checks that no `export default` ts block has a top-level `  command:`.
- `packages/apps/website/seo/installPromptDryRun.unit.test.ts` (+1 / -11): the `postSetupWorkspace*` fields and assertions are gone. The passthrough case keeps `postTeardownWorkspace*` only. The worktree-preparation case asserts `postTeardownWorkspaceCommand` is unset instead.

Status:

- **With the tests skipped:** `npm run test -w=@lumpcode/website` passes (30 passed, 5 skipped).
- **Before the impl (unskipped):** in the link test, both link cases already pass on today's DOCS and code. The canonical-sections case fails on `author/workflows.md#prepare-once-per-branch` and `reference/migrate-0-12.md#the-lean-lump-config`. The two install-prompt cases fail too: the prompt and the skill still show `postSetupWorkspaceFn` and `contextListJson`.

### impl stage

This stage's marker commit does not exist yet. Working tree, 59 files. Every file of `expect.yml` changed.

- **Tests unskipped.** `docsLinks.unit.test.ts` and the two install-prompt cases in `installPrompt.unit.test.ts`. No other test edit.
- **DOCS reference.**
  - `config/lump.md` (-48/+33): the parent's field list only. "Field forms" covers functions and `agent.command` (tag or imported module). The defaults section says local, then project `command` fill in `agent.command`.
  - `config/types.md` (-71/+58): Contexts, `WorkflowInput` with `once`, and an Agent section (`LumpAgentConfig`, `AgentOptionsOf`). Lifecycle keeps `PostTeardownWorkspaceFn` only, and modules have no `setup` / `teardown`.
  - `config/advanced.md` (-39/+16): a "Branch order" section and the failure table (per-context `push: false`, `gitDiscardFailed`).
  - `config/project.md` (-3/+10): what-goes-where table. `config/local.md` (-1/+1).
- **DOCS reference pages.**
  - `reference/migrate-0-12.md` (-14/+217): `## The lean lump config` with eight subsections (context sources, agent, hooks, command module `createSession`, `postSetupWorkspace*`, module paths, `skipCommitAndPush`, `push: false` per context), plus agent-prompt item 5.
  - `reference/commands.md` (-4/+4): `lump-create` stub, `lump-plan` resolved agent, `reset-presets` per-version folder.
  - `reference/troubleshooting.md` (-5/+5).
- **DOCS author.**
  - `author/contexts.md` (-60/+89): rewritten around `contexts`. It covers the list, a function with `files()`, `fromPathTemplate` with `options`, and `matchFiles` with its merge rule. It has the "before `workflow`" sentence.
  - `author/agents.md` (-38/+28): `agent`, layering, typed `agent.prompt()` options and their limits, `createSession` only, and the per-version tag resolve order.
  - `author/workflows.md` (-14/+36): new "Prepare once per branch" section.
  - `author/write-a-lump.md`, `author/recipes.md` (PR title and body, "Not pushed (still toDo)"), `author/backlog.md`.
- **DOCS start.** `start/run.md` (-8/+12, canonical per-context push) and `first-pr.md`, `terms.md`, `software-factory.md`, `observe.md`.
- **DOCS examples.** `sweeps.md` (`matchFiles`, and a `contexts` function reading the JSON), `issue-queues.md`, `pipelines.md` (`fromPathTemplate` `options`), `backlogs.md`, and `building-blocks.md` (the dev server drops `npm ci`).
- **Website.**
  - `app/assets/install-prompt.md` (-8/+12): `TEMPLATE_AGENT`, `defineLump<V, RV, CV, C = typeof COMMAND>`, and the `postSetupWorkspaceFn` sentence removed.
  - `app/utils/site.ts` (-20/+20) and `seo/generateSeoFiles.ts` (-1/+1).
- **Skill.** `SKILL.md` (-61/+60), `references/pick-a-shape.md`, and `assets/lumps/context-list-json/config.ts` renamed to `path-template/config.ts` (`git mv`, staged). The `coverage-sweep`, `retry-until-green` and `branching-workflow` assets changed too.
- **READMEs.** Root, cli, cli-utils, cli-types, recipes, and `packages/core/README.md` (-21/+37: `contexts` and `discoveryBranch`, `files()`, `once`, a `gitDiscardFn` section).
- **Root `AGENTS.md` (-2/+1)**: the git-mutation line names `postTeardownWorkspace*` only, and the "Lean API" preference moved into `ontology/lump.md`.
- **`.agents/memory`.** The 14 files listed, plus `domain/daemon.md` and the `ontology/` and `domain/` `AGENTS.md` indexes.

Checks:

- **Website tests.** `npm run test -w=@lumpcode/website` passes: 35 tests, none skipped. That includes the link test and the install-prompt dry run, where the template and first lump pass `lump-plan`.
- **Site build.** `npm run generate -w=@lumpcode/website` succeeds.
- **Typecheck.** Every changed DOCS snippet that is a full file (36 blocks, after blocks only) typechecks against the built packages in a scratch `/tmp` folder (strict, bundler resolution, not committed). That includes each alternative of the migrate-0-12 contexts block on its own. The skill assets, the `site.ts` configs and the README snippets typecheck the same way.

## Gap

- **Link test size.** It is 105 lines, not about 70, because of the added canonical-sections case. That case checks the goal 3 table and the new migrate-0-12 heading, which the requirements' link test alone would not catch.
- **No per-field anchors.** The removed-field errors print only the bare `…/migrate-0-12` URL (`validateLumpJsConfigFields`, `getJsConfigFromLumpName`). The URL test therefore covers them at page level. Per-field anchors are only checked if the code starts printing them.
- **Narrow `command` check.** The top-level `command` check is narrower than goal 2's `^\s*command:` grep. It only looks at `export default` blocks with a two-space indent, so that a `TEMPLATE_AGENT = {\n  command: … }` const in the template stays allowed.
- **Grep hits that remain.**
  - Three hits in DOCS are not lump fields: the history YAML key in `config/lump.md`, `AgentCommandModule.command` in `config/types.md`, and a `defineCommandModule({ command })` in `author/agents.md`.
  - `branchFn` stays in `packages/core/README.md` and in `.agents/memory/domain/engine-lifecycle.md` and `locks.md`, as the core input that goal 8 keeps.
- **Steps section.** `expect.yml` says "the steps section stays as removed-fields left it". Its 0.12 after snippet and the "JSON configs" after snippet still used `command` and `contextListJson`, which fail the load in 0.12.x. Both now use `agent` and `fromPathTemplate`. The section's table and prose are unchanged, except one sentence: `push: false` now holds back the context, and a throw stops the branch.
- **Pre-existing modifier names.** The DOCS and the skill listed `$camel`, `$kebab`, `$snake`, `$lower`, `$pascal`. `fromPathTemplate` only knows `$camelCase`, `$kebabCase`, `$snakeCase`, `$lowerCase`, `$pascalCase` (and `$upperFirst`). The rewritten tables use the real names.
- **Line counts.** These go well past the estimates:
  - `migrate-0-12.md` is +217 against +150, because each removed field has its own snippets.
  - `author/contexts.md` is +89 against +70, from the `files()` input table and the two kit-helper examples.
  - `core/README.md` is +37 against +30.

  The rest are within a few lines of their estimates.

## Review

### Problems found

- **The `llms.txt` facts named removed fields.** `seo/generateSeoFiles.ts:31` listed `getContextListFn` and `setupFn` by name. That fails the goal 2 grep, and the acceptance criteria say the website must be clean. The "Gap" grep missed it: a filter on `migrate-0-1[12].md` dropped the whole line, because the line also links to `migrate-0-12.md#the-lean-lump-config`.
  - **Cause:** implementation error.
  - **Fix:** the fact now names the groups ("the context sources `contexts` replaces, a top-level `command` now in `agent`, the setup and teardown hooks") and keeps the lean-config link.
  - **Test:** a new case in `seo/installPrompt.unit.test.ts` (`shows no removed lump field in the llms.txt facts or the site examples`). It runs `generateSeoFiles` and applies the goal 2 regex to the generated `public/llms.txt` header and to `app/utils/site.ts`. It also checks that the header names `contexts` and the lean-config anchor. It failed before the fix (`expected 'getContextListFn' to be undefined`). `npm run test -w=@lumpcode/website` now passes: 36 tests.

### Checked and sound

- **Crash, kill -9, timeout, signal, other processes:** not applicable. No product code changed. The only runtime file is `generateSeoFiles.ts`, a build step that rewrites `public/` whole on each run.
- **Code outside the change against the new rules:** no CLI, core or recipes source prints a docs URL that fails to resolve (the link test scans all three). Every printed migrate link is the bare page or `#daemons-become-groups`.
- **Docs against code:** checked against the source and correct:
  - `once`: a throw stores nothing; a different callback warns once per key and returns the stored value (`createOnce/main.ts`).
  - The `matchFiles` merge rule and its second argument (`matchFiles/main.ts`), and `ContextsInput` (`core/src/types/Contexts.ts`).
  - The removed-field message (`validateLumpJsConfigFields/main.ts:16-35`).
  - The PR title and body with "Not pushed (still toDo)" (`openPrPostTeardown/main.ts:72-95`).
  - An all-`push: false` batch ends `nothingToDo` (`runExecutor/main.ts:306`).
  - The `lump-plan` `agent:` line (`lump-plan/main.ts:94-98`) and the `lump-create` `contexts` stub (`lump-create/main.ts:91`).
  - The `createSession` UUID fallback (`createCliAgent/main.ts:116`), `GitDiscardFn` (`core/src/types/GitDiscardFn.ts`), and the `discoveryBranch` default (`runLump/main.ts:58`).
- **Goal 1:** `config/lump.md` lists exactly the parent's fields, `branchFn` appears nowhere in DOCS, and the defaults section says local, then project `command`.
- **Goal 3:** each topic has one canonical section. Other pages summarize in a line and link to it.
- **Goal 4:** migrate-0-12 has one subsection per Removed-fields row plus the `push: false` subsection, and agent-prompt item 5.
- **Goal 6:** the install prompt's `defineLump` has the shape of `.lumpcode/templates/main.ts` (`TEMPLATE_AGENT`, `C = typeof COMMAND`, the cast that keeps `C`).
- **Goals 7 to 9:** the skill, the READMEs, root `AGENTS.md` and memory are clean under the goal 2 grep. The remaining hits are only the documented exceptions (`branchFn` as a core input, `AgentCommandModule.command`, an inline `defineCommandModule({ command })`, the history YAML key).
- **Ambiguities resolved as the parent implies:**
  - The steps section's after snippets moved to `agent` / `fromPathTemplate`: a 0.12 snippet must load in 0.12.x (decision 15).
  - The top-level `command:` test only looks at `export default` blocks, so the template's `TEMPLATE_AGENT` const stays allowed.
- **Tests attack behavior:**
  - The link test resolves real files and headings with the site's own `slugify`.
  - The dry run executes `lump-plan` on the prompt's template and first lump.
  - The new case reads the generated `llms.txt`.
- **Nit, left as is:** the next `llms.txt` fact still says `openPrPostTeardown` comes "from `@lumpcode/recipes`", while the edited fact says helpers come from `lumpcode`. Both packages export it, so neither is wrong.
