# AGENTS.md

Lumpcode is a git-first loop manager: a CLI that runs a coding agent through a long campaign of work (a **lump**), one unit of work (a **context**) at a time, and pushes a branch per run for review by PR merge. Progress is marker commits on the git remote; there is no database. Apache 2.0, open source at `lumpcode/lumpcode`. Commit this file and `.agents/` with repo changes so collaborators and hooks share the same context.

## Memory

`.agents/memory/` holds the durable conventions, ontology, and product rules this guide does not repeat. Before a task, read `.agents/memory/AGENTS.md`, then the matching subfolder `AGENTS.md` and topic files. Those nested indexes are not auto-loaded.

| Folder | Read before |
| --- | --- |
| `ontology/` | Touching any core concept (lump, context, status, workflow, workspaces, branches, daemon) |
| `domain/` | Changing engine, CLI, daemon, recipe, or lump behavior |
| `code-conventions/` | Writing code, tests, CLI commands, skills, or a release |
| `writing/` | Editing README, `packages/apps/cli/DOCS/`, the website, schemas descriptions, or articles |

Skills live in `.agents/skills/`. After a ticket lands, `capture-learnings` writes its `learnings.md`; `update-memory` turns completed tickets' learnings (and the Learned sections below) into memory and skill updates.

## Preferences

- Limit change scope to the packages named in the task; note follow-up work for other packages separately.
- Write functions as `function` declarations or arrow functions; one destructured object argument for 3+ parameters; return `Success<T>` / `Failure<string>` (`success()` / `failure()` from `@lumpcode/core`) for expected failures.
- Prefer integration tests with real fixtures over mocks; test behavior, not implementation.
- Keep user-facing docs aligned with real CLI behavior, with no implementation detail an operator does not need. One canonical section per cross-cutting topic; link to it instead of re-explaining.
- Say **resumable**, not idempotent. A context is a unit of work, never "one file" or "one PR" by definition.
- Anonymize client and mission material in anything public: no company, industry, or codebase identifiers.
- Ask only blocking questions before a long unattended task, then work autonomously.

## Layout

npm workspaces (not pnpm), Node 22, TypeScript, Vitest, Commander, Zod (CLI only).

| Package | Role |
| --- | --- |
| `packages/core` | `@lumpcode/core`: the engine (`runLump`). No `zod` dependency |
| `packages/apps/cli` | `@lumpcode/cli`: the `lumpcode` command (ncc bundle, no library entry). Docs in `DOCS/<section>/<page>.md`, rendered by the website |
| `packages/apps/cli/cli-types`, `cli-utils` | Published authoring types and `define*` helpers; prefer `cli-utils` |
| `packages/recipes` | `@lumpcode/recipes`: recipe factories and kit |
| `packages/apps/dashboard` | Private: read-only worker dashboard served by `lumpcode dashboard` |
| `packages/apps/website` | Private: lumpcode.com (Nuxt), landing and `/docs` |
| `.lumpcode/` | This repo's own lumps (`backlog`, `qol`, `bugfixes`, `docs`, `ideasToBacklog`, abstraction pair) |

Build order: core → cli-types → cli-utils → recipes → cli (`npm run build`, Turborepo; the website and `@lumpcode/ui` stay outside that script). `npm run check-types` typechecks every published package, the dashboard and `.lumpcode` (CI and the code lumps run it). `npm run test -w=<package>` per package; CLI E2E with `npm run test:e2e:ci` after bundle or daemon changes. `npm run website` serves the site. `npm run worktree -- <branch>` creates a dev worktree under `.worktrees/<branch>` (copies `.env` files, runs `npm i`). Git flow: `GIT-FLOW.md` (`dev` integration, `ver/X.Y.Z` releases, merge commits into `main`).

## What not to do

- Do not write that Lumpcode opens pull requests. The CLI stops at `git push`; `openPrPostTeardown` is opt-in.
- Do not add a status store beside git. Marker commits on the remote are the only source of truth.
- Do not document `supervise`, `login`, or `logout` as operator commands.
- Do not import another command's `main` module from a command; shared logic goes in a CLI util.
- Do not put git mutations in `postSetupWorkspace*` / `postTeardownWorkspace*` hooks (they run outside the git lock).
- Do not run `git init` for fixtures outside `os.tmpdir()`.
- Do not store unrelated secrets or VM config under `~/.lumpcode`.

## Learned User Preferences

Continual learning appends new preferences here. `update-memory` moves durable ones into `.agents/memory/` and removes them from this list.

- TypeScript first (decided 2026-11-23): public docs, website and examples show TypeScript lumps only. JSON lump configs were removed in 0.12.0 (a `config.json`-only lump fails to load). Do not add JSON or YAML config features (`config-fn-as-script`, `yaml-lump-configs` are parked).
- The way to use Lumpcode is templates: `.lumpcode/templates/<name>.ts` exporting a plain `defineLump(config)` with the team's needs (agent, model, workspace setup, open a PR after push), then lumps that wrap a recipe or their own config in it. Templates are a convention, not a library feature: plain JavaScript decides merging, a repo may have several, and some command options rely on the convention (`lump-create --template`). Say "everything you can code with your agent can become a factory".
- npm is the only distribution (decided 2026-11-24): no SEA or native binaries. The global CLI alone must run and type a TypeScript lump that imports `@lumpcode/*`; never require a project `npm install` for Lumpcode's own packages.
- Opening a PR stays a recipe kit helper (`openPrPostTeardown`), wired in the template, never a CLI feature. The CLI is not linked to GitHub, GitLab, Bitbucket or Azure DevOps.
- Worker deployment is static for now: templates in the repo plus a website page that builds cloud-init or one-click links in the browser. No Lumpcode backend; a paid hosted worker is a later, blocked idea (`hosted-workers`).
- Dashboard auth is one shared password with a login page, not accounts. A non-loopback bind without a password refuses to start.
- Lumpcode is a library first, a CLI second (decided 2026-11-26): `workflow` (one async function with `agent`, `shell`, a returned `succeeded` / `push` / `message` / `variables`) is the API (steps were the second, declarative one until 0.12.0 removed them). Workflow recipes and kit helpers take the plain names (`featureBacklog`, `retryUntilGreen`). Backlog `desc.yml` uses `stages` (`workflow` is its deprecated name). Contract: `workflow-api/requirements.md` in the backlog lump.
- Steps leave Lumpcode (decided 2026-12-02): deprecated in 0.11.0 with a warning, and removed in 0.12.0 from the public API and from core (one workflow per context), JSON lump configs with them, no compatibility adapter. In 0.12.x any removed lump field still present (`steps` / `prompt` / `registerCommands`, lean-api's removed fields) fails the load with one message naming the replacements (decided 2026-12-17; a later version drops the safeguard); how to convert: `DOCS/reference/migrate-0-12.md`. Items: `steps-deprecation-warning`, `remove-steps` in the backlog lump.
- Order of work: `.lumpcode/lumps/backlog/backlogItems/todo/` (priorities and `dependsOn`); `keep/` parks items kept but not scheduled. The cross-lump roadmap `last-20-percent-requirements.md` was retired on 2026-12-08 (git history).
- One package (decided 2026-12-03): `npm i -g lumpcode` installs the CLI and exports `cli-utils` and `recipes` from its root, with exact internal versions; `@lumpcode/cli` depends on `@lumpcode/core` only. The bin passes its folder as `LUMPCODE_LIBRARY_DIR`, and a lump's `lumpcode` import uses the project's install when present, else that folder (shown by `lump-plan`). `@lumpcode/*` imports keep needing a project install (narrowed 2026-12-08). A TypeScript lump needs no `package.json` or root `tsconfig.json`; editor types come from `.lumpcode/tsconfig.json` and a generated `.lumpcode/.types/`. Item: `cli-bundled-authoring-packages`.
- Recipes are CLI generators through `lump-create --recipe`: each recipe registers its name, description and starter files in `@lumpcode/recipes` (parked: `keep/factory-templates`).
- Lean API (decided 2026-12-07): after steps, a lump's work is three functions, `contexts`, `workflow`, `followup` (per branch, after the push, in a detached host, until merged). Contracts: `lean-api/requirements.md` and `followup/requirements.md` in the backlog lump; order `remove-steps` → `agent-command-module` → `orchestration-rearch` → `lean-api` → `lump-sessions` → `followup`; the worker re-architecture and `lean-api` both ship in 0.12.0, one breaking release (decided 2026-12-14), later versions decided at release. Preparing a workspace is usage (`once` in the workflow), not a library hook.
- Groups replace daemons in 0.12.0, before `lean-api` (decided 2026-12-13, moved 2026-12-14, `completed/orchestration-rearch` decisions 13 to 17): a group is committed JSON or YAML (`.lumpcode/groups/<id>.json`), not TypeScript, because it is scheduling data the worker reads with `git show`, without a refresh. This is a deliberate exception to TypeScript first, not a JSON feature to remove; TypeScript groups may come later.

## Learned Workspace Facts

Continual learning appends new facts here. `update-memory` moves durable ones into `.agents/memory/` and removes them from this list.

- The Cursor CLI became Grok Build on 2026-11-30 (`grok`, new flags, no `create-chat`). The `grok` preset ships but is unlisted (decided 2026-12-04): it is not tested against a real Grok Build account yet, so docs, `setup`, and scaffolds use `cursor`, which is not deprecated. Do not mention `grok` in docs or the website until the backlog item `remove-cursor-preset` (grok verified first) lands.
