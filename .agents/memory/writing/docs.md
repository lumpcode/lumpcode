# Docs and vocabulary

Rules for `README.md`, package READMEs, `packages/apps/cli/DOCS/`, and published JSON schemas.

### Positioning & vocabulary
- **Headline & pitch**: lead with **Stop being the loop. Define the work once.** (root/CLI READMEs, npm `@lumpcode/cli` description, GitHub About); use *"a small software factory, as code"* as secondary/SEO framing (never "fleet of micro software factories", never "set up once"). Say *"everything you can code with your agent can become a factory"*.
- **Core facts to carry**: agent runs inside the repo with existing skills/`AGENTS.md`/docs; git is the only state; PRs are opened by the user, or by kit helpers the author calls after `git push` (`openPr` in `finish`); never claim the CLI opens PRs; worker belongs on an always-on machine; `@lumpcode/recipes` is recipes-first, then kit.
- **Terms**:
  - **Lump**: committed factory (`.lumpcode/lumps/`, both repetitive sweeps and planned roadmaps).
  - **LUMP** backronym (*Loop Using Multiple Prompts*): only in root README **Why the name**, never on the website.
  - **Loop engineering**: allowed in `DOCS/start/terms.md` and `loop-engineering` npm keyword, not README intros.
  - Use **project workspace**, **execution workspace**, **branch workspace** (`ontology/workspaces.md`), **discovery worktree**, **execution worktree**, **PR merge** (not vague "human review"), and **resumable** (not "idempotent"). Prefer periods/commas over unnecessary em dashes.
  - **Public surface only**: in user-facing docs, the website, the dashboard, and CLI human output, only use code/type names that users can import from `lumpcode` (plus config keys, CLI flags, and real error codes they see). Keep internal implementation names (`LumpExecution`, `Supervisor`, `Orchestrator`, `Executor`, `DueItem`, due/execution queues, followup host) out of operator copy — say **run**, **worker**, **turn**, **queued/running runs**, **followup**. Internal architecture belongs solely on `DOCS/reference/how-lumpcode-works.md`.

### Structure & canonical pages
- **Workflow first**: all public examples use TypeScript `async workflow({ context, agent, shell })` with `contexts` written before `workflow` and `agent: { command }` (typechecked against built packages).
- **One canonical home per topic** (link instead of repeating):
  - Workflows / `agent` / `shell` / `once` / kit: `DOCS/author/workflows.md`
  - `followup`, its input, host lifecycle, `openPr` / `listenPrComments` / `listFollowups`, the coordinator example: `DOCS/author/followups.md`; `followup-list` / `followup-close`: `DOCS/reference/commands.md#followups`
  - Contexts & `fromPathTemplate` / `matchFiles`: `DOCS/author/contexts.md`
  - `agent` & prompt options: `DOCS/author/agents.md`
  - `envFiles` / `refreshCommand` vs `once`: `DOCS/config/project.md#prepare-every-worktree`
  - `openPr` PR body and options: `DOCS/author/recipes.md#open-a-pull-request-after-push`
  - `reset-presets`: `DOCS/reference/commands.md#lumpcode-reset-presets`
  - Run lifecycle, locks, branch resolution, `push: false`: `DOCS/start/run.md`
  - `maximumNumberOfConcurrentBranches` (caps `lump/<name>/*` branches, not PRs): `DOCS/start/worker.md`
  - Package imports & editor types: `DOCS/reference/packages.md`
  - Removed 0.12 fields & old lean config: `DOCS/reference/migrate-0-12.md#the-lean-lump-config` only (never mention `branchFn` as a lump field).
- **Tutorials & flags**: `DOCS/start/first-pr.md` is self-contained; `DOCS/start/terms.md` owns definitions (no writer-only Terminology sections). Document only current CLI flag spellings (no unasked migration guides). Document cross-lump `dependsOnContexts` in CLI DOCS only (not `packages/core/README.md`).

### Packages, READMEs & schemas
- **Package READMEs**: operator-facing (no "private monorepo" / "Published …" framing); point to `npm i -g lumpcode` and `from 'lumpcode'`; include `homepage` (`lumpcode.com` or matching docs page) and `software-factory` keyword.
- **Root `README.md`**: no early-dev disclaimer; factory pitch + short fleet proof up front; lumpfish blockquote, `assets/lumpfish.jpg` (~240px, Tiit Hunt CC BY-SA 3.0 credit), and LUMP backronym in closing **Why the name** (no lumpfish image in npm READMEs).
- **`packages/apps/cli/README.md`**: use absolute GitHub URLs to `packages/apps/cli/DOCS/...` (relative links 404 on npmjs.com); keep relative links inside `DOCS/`.
- **Schemas**: CLI (`projectConfig`, `localConfig`, `groupConfig`) and recipes (`backlogDesc`, `featureBacklogDesc`) JSON schemas are public docs — keep descriptions and examples aligned with behavior.
- **Automated link/field checks**: `npm run test -w=@lumpcode/website` (`docsLinks.unit.test.ts`, `installPrompt.unit.test.ts`).
