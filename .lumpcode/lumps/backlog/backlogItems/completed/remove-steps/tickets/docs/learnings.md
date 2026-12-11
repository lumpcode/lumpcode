# Learnings

## Expected

`desc.yml` / `requirements.md` (ticket `docs`, stage `impl`, after `core-renames`): docs, website, package READMEs, memory and the `lumpcode` skill describe one API. Delete `DOCS/author/steps.md`. Add `DOCS/reference/migrate-0-12.md` with the steps section: a steps lump as a workflow, each removed `…Steps` recipe and kit helper (`shellCommand`, `resolveImplValidateCommand` included) with its replacement, JSON as `config.ts`, `registerCommands` and `--prompts` removed. Removed fields are described as ignored with a warning; a lump with no `workflow` and a JSON-only lump as invalid. Website nav: Steps out, Migrate to 0.12 in, old steps URLs redirected. Acceptance: no doc mentions steps or JSON lump configs outside the migration page; the website builds. `expect.yml` lists 35 files, about −400 / +170 lines, with `migrate-0-12.md` at +110. No `testPlan.md`.

## Landed

Working tree, no marker commit yet. Every file in `expect.yml` changed:

- New `packages/apps/cli/DOCS/reference/migrate-0-12.md` (+120): steps → workflow (warnings, `workflow is required.`, a before/after example, a per-feature table), the steps recipes and kit table, JSON → `config.ts` (load error, `lump-create --config`, schema no longer published), `lump-plan` (`--prompts`, `run`, `promptsByContext`), events/history/transcripts without `stepIndex`, core (`RunLumpFailure*`, `aborted`).
- Deleted `DOCS/author/steps.md` and `.agents/memory/ontology/steps.md` (its workflow and `contextRunState` content moved to `ontology/lump.md`).
- DOCS edited: `author/{recipes,workflows,agents,write-a-lump}.md`, `config/{lump,advanced,types}.md`, `examples/backlogs.md`, `reference/{commands,troubleshooting,migrate-0-11}.md`, `start/{terms,run,observe}.md`, `README.md`.
- Website: `app/utils/docsNav.ts` (nav item and 3 redirects: `/docs/author/steps`, `/docs/prompts`, `/docs/author/prompts` → `/docs/reference/migrate-0-12`).
- READMEs: `packages/core`, `packages/recipes`, `cli-utils`, `cli-types`.
- Skill: `.agents/skills/lumpcode/SKILL.md`, `references/pick-a-shape.md`.
- Memory: `.agents/memory/AGENTS.md`, `ontology/{AGENTS,lump,command,context-status}.md`, `domain/{engine-lifecycle,recipes,commands-and-presets}.md`, `code-conventions/{cli-framework,code-style}.md`, `writing/{docs,website}.md`; root `AGENTS.md`.
- Validation: `nuxt generate` passes (64 routes, `_redirects` has the new 301s, `llms.txt` lists Migrate to 0.12). The new snippets typecheck against the built packages (`tsc -p .lumpcode/tsconfig.json` on a scratch lump, removed afterwards).

## Gap

- Files outside `expect.yml`: `packages/apps/website/seo/installPrompt.unit.test.ts` (the skill test expected `DOCS/author/steps.md`; it now expects `DOCS/reference/migrate-0-12.md`), `seo/installPromptDryRun.unit.test.ts` (asserted `lump-plan`'s removed `run` field), and `seo/generateSeoFiles.ts` (the `llms.txt` line said steps and JSON were "deprecated in 0.11").
- Stale `lump-plan` text that `expect.yml` did not list: `run: workflow` also appeared in `author/workflows.md` and `start/run.md`, and `--todoOnly` said it filtered prompts. The `DOCS/config/types.md` command module note now says `command` receives the prompt's `sessionId`.
- Root `AGENTS.md` changed 4 lines, not 3: the "library first" preference also called steps "the second API" and named the `Steps` suffix.
- Line counts are close to the estimates, except `migrate-0-12.md` (+120 against +110, because the before/after example is two blocks with imports) and `.agents/memory/domain/commands-and-presets.md`, which kept a shortened `command` file-ref rule instead of deleting the whole `promptTemplate` line.
- `migrate-0-11.md` is a migration page too, so it still mentions steps: AC1 is read as "outside the migration pages".
- Pre-existing, not fixed: after `npm run build`, `seo/installPromptDryRun.unit.test.ts` › "lump-plan dry run" fails with `Cannot import lumpcode`. The fixture links only `@lumpcode/*` packages but the install-prompt lump imports `lumpcode`. Without a build the test is skipped. CI does not run the website tests.
