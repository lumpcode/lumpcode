# Requirements: Docs for the lean lump config

| Field | Value |
| --- | --- |
| **Backlog** | `docs` · priority **32** · sub-ticket of `lean-api` |
| **Status** | Pending implementation |
| **Depends on** | `agent-prompt-options`, last of the chain: every product change of `lean-api` has landed |
| **Packages** | `packages/apps/cli/DOCS/`, `packages/apps/website` (examples, install prompt, `llms.txt` facts), package READMEs, the published skill `.agents/skills/lumpcode/`, the root `AGENTS.md`, `.agents/memory/`. No product code. |
| **Contract** | [`lean-api/requirements.md`](../../requirements.md) stays canonical; this file scopes the ticket. On a conflict, the parent wins. |

## Problem statement and motivation

After the other lean-api tickets, pages, examples, the skill and memory still show the old lump config: `contextListJson` / `getContextListFn` / `contextMatchFn`, `command`, agent keys in `lumpVariables`, `setupFn`, `postSetupWorkspace*`, `skipCommitAndPush`, a branch that stops at the first `push: false`, and one shared preset folder that an upgrade without postinstall leaves stale. A user copying any of them gets a load error in 0.12.x (decision 15).

## Goals

Describe what the sibling tickets shipped, with their names and messages (read the code, not this file, for exact strings). Follow every file of `.agents/memory/writing/`.

1. **Config reference.** `DOCS/config/lump.md` lists exactly the parent's "lump config after this umbrella" and links to Migrate to 0.12 for removed fields instead of listing them. `branchFn` goes (decision 14), as do the module-path and JSON-path forms (decision 12). The `lumpVariables` row shows the reuse spread (decision 7). The defaults section says local, then project `command` fill in `agent.command`.
2. **Every snippet uses the lean API.** DOCS, READMEs, website and the `lumpcode` skill use `contexts` (written before `workflow`), `agent` and per-context `push`; none shows a removed field. Find them with `grep -rnE 'getContextListFn|contextMatchFn|contextListJson|contextOptionsFn|setupFn|teardownFn|postSetupWorkspace|skipCommitAndPush|contextRunState|codeBasePaths|branchFn|lumpVariables: \{ (model|extraArgs|agentPermissions|outputDetail)|^\s*command:'` over the files of `expect.yml`.
3. **Topics the siblings added**, each in its canonical section (linked from everywhere else):

   | Topic | Canonical section |
   | --- | --- |
   | `contexts`: a list, a function with lazy `files()`, the kit helpers `matchFiles` / `fromPathTemplate` imported from `lumpcode` (merge rule, `options` argument); one sentence: an inline `contexts` function must come before `workflow` for its variables to reach the workflow's types (decision 5) | `author/contexts.md` |
   | `agent: { command, model, extraArgs, options }`, layered agent, then session, then call; local / project `command` fill in `agent.command`; `lump-plan` shows the resolved agent; `agent.prompt()` options typed from `agent.command` without annotation, and the limits of `agent-prompt-options` (no `agent.command` in the lump, a recipe's workflow, a template whose command is a `string` variable: untyped) | `author/agents.md` |
   | What goes where: `envFiles` and `refreshCommand` for what the config load needs, `once` for what only the work needs (decision 10) | `config/project.md#prepare-every-worktree` |
   | The `once` API (key, batch memory, warning on a different callback) | `author/workflows.md`, new section "Prepare once per branch" |
   | Per-context `push` (decision 11): defaults to `true`; on a worker `push: false` resets that context and keeps it `toDo`, the others push; a batch where every context returns `push: false` pushes nothing and ends `nothingToDo`, not failed; shared mode ignores `push` and lists each context's `message` before the review prompt | `start/run.md#when-a-context-is-not-pushed` |
   | `openPrPostTeardown`: title names the pushed contexts; body lists every context's `message`, then "Not pushed (still toDo)" | `author/recipes.md#open-a-pull-request-after-push` |
   | Presets per CLI version (decision 17): shipped presets live in `~/.lumpcode/commands/presets/<cliVersion>/`, each CLI reads only its own folder, the first config load installs a missing one; `reset-presets` rewrites the current version's folder. `author/agents.md`'s tag resolve order names that folder | `reference/commands.md#lumpcode-reset-presets` |

4. **Migrate to 0.12.** New section `## The lean lump config` in `DOCS/reference/migrate-0-12.md`: one sentence that a removed field still present fails the load in 0.12.x (`lump-plan`, `run`, the worker) with one message listing each field and its replacement; one subsection per row of the parent's "Removed fields" table with a before / after snippet (the steps row stays as `removed-fields` left it); a subsection for `push: false` on a branch of several contexts. The page's agent prompt gets one item pointing at this section. The `agent-command-module` section stops saying a preset's `setup` returns `{ sessionId }` and that `lumpVariables.agentPermissions` / `outputDetail` are the lump level. Every `lumpcode.com/docs/…#anchor` the CLI prints resolves to a heading.
5. **Types and advanced pages.** `config/types.md` shows `Context`, `ContextsInput`, `Contexts`, `WorkflowInput` (with `once`), `WorkflowResult`, `LumpAgentConfig`, `AgentOptionsOf`, `AgentCommandModule` without `setup` / `teardown`; "Lifecycle" keeps only `PostTeardownWorkspaceFn`. `config/advanced.md` keeps the branch order (`contexts`, workflow per context, commit or discard, push, `postTeardownWorkspace*`) and the failure table with the per-context `push: false` row.
6. **Website and `llms.txt`.** `app/utils/site.ts` examples and `anatomyParts` use `contexts` and `agent`. `app/assets/install-prompt.md` (the source; `public/install-prompt.md` is generated) takes the shape of this repo's template, `defineLump<V, RV, CV, C = typeof COMMAND>` with its agent defaults in a `TEMPLATE_AGENT` const (`agent: { ...TEMPLATE_AGENT, ...config.agent }`), and drops the `postSetupWorkspaceFn` sentence; `agent-config` and `contexts-migrate` already moved it to `agent` and `contexts`, this ticket polishes the prose. `seo/generateSeoFiles.ts` facts name `contexts`, `workflow` and the lean-config migration.
7. **Published skill.** `.agents/skills/lumpcode/` (`SKILL.md`, `references/pick-a-shape.md`, the four `assets/lumps/*/config.ts`) teaches the same; its `defineLump` is the install prompt's. The `context-list-json` asset becomes `path-template`.
8. **`packages/core/README.md`**, the parts no earlier ticket edits (`remove-lifecycle-hooks` dropped the hook and `contextRunState` sections; `push-per-context` the failure reasons and the `push: false` sentence): `contexts` and `discoveryBranch` replace `getContextListFn` (quick start, parameter section, `CodeBasePath`, `lumpVariables`, the diagram's lazy walk), the workflow input lists `once`, and a `gitDiscardFn` section joins the git functions. `branchFn` stays a core input.
9. **Root `AGENTS.md` and memory.** The "What not to do" git-mutation line names `postTeardownWorkspace*` only. `.agents/memory` states the lean config as general rules (files in `expect.yml`), `domain/commands-and-presets.md` included for the per-version preset folder; the "Lean API" learned preference moves into memory.

## Non-goals

- Any product code, schema or printed string: the siblings' work.
- `DOCS/reference/migrate-0-11.md`, the `DOCS/*.md` redirect stubs and `articles/`: historical or unchanged.
- `followup` and named sessions: not documented until their umbrellas land.

## Testing strategy

| Level | What |
| --- | --- |
| Unit, new | `packages/apps/website/app/utils/docsLinks.unit.test.ts`: every relative link between DOCS pages resolves to a file and its `#anchor` to a heading (`slugify` from `renderMarkdown.ts`); every `lumpcode.com/docs/<section>/<page>#anchor` in non-test sources of `packages/apps/cli/src`, `packages/core/src` and `packages/recipes/src` resolves the same way. |
| Unit, updated | `seo/installPromptDryRun.unit.test.ts` (the `postSetupWorkspace*` cases go) and `seo/installPrompt.unit.test.ts` (markers on the new fields). |
| Build | `npm run generate -w=@lumpcode/website` (prerender crawls every docs link). Each changed TypeScript snippet and skill asset typechecks once against the built packages (scratch, not committed). |

## Acceptance criteria

- The grep of goal 2 finds nothing in DOCS (except the before snippets of migrate-0-12 and migrate-0-11), the READMEs, the website, the skill and `.agents/memory`.
- `config/lump.md` lists the parent's fields and no other; `branchFn` appears nowhere in DOCS.
- Each topic of goal 3 is explained once, in its canonical section; other pages link to it.
- Every removed field has a before / after snippet in migrate-0-12.
- The install prompt's template and first lump pass `lump-plan` in its dry-run test; the link test passes.
