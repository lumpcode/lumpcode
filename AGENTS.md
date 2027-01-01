# AGENTS.md

Lumpcode is a git-first loop manager: a CLI that runs a coding agent through a long campaign of work (a **lump**), one unit of work (a **context**) at a time, and pushes a branch per run for review by PR merge. Progress is marker commits on the git remote; there is no database. Apache 2.0, open source at `lumpcode/lumpcode`. This file, `.agents/memory/`, `.agents/skills/`, and the stage/review prompt builders in `.lumpcode/` are this repo's **steering files**; commit them with repo changes so collaborators and hooks share the same context.

## Memory

`.agents/memory/` holds the durable conventions, ontology, and product rules this guide does not repeat. Before a task, read `.agents/memory/AGENTS.md`, then the matching subfolder `AGENTS.md` and topic files. Those nested indexes are not auto-loaded.

| Folder | Read before |
| --- | --- |
| `ontology/` | Touching any core concept (lump, context, status, workflow, workspaces, branches, worker) |
| `domain/` | Changing engine, CLI, worker, recipe, or lump behavior |
| `code-conventions/` | Writing code, tests, CLI commands, skills, or a release |
| `writing/` | Editing README, `packages/apps/cli/DOCS/`, the website, schemas descriptions, or articles |

Skills live in `.agents/skills/`. After a ticket lands, `capture-learnings` writes its `learnings.md`; `update-memory` turns completed tickets' learnings (and the Learned sections below) into memory and skill updates.

## Preferences

- Start from the naive solution; only add abstraction, indirection, or surface area when a concrete blocker or hole forces it.
- Prefer smaller interface surface that preserves or expands capability (compose or unify existing primitives before adding new flags, options, or concepts).
- Avoid parameter-drilling: when a function can read a value directly from its source of truth with context it already has, resolve it there instead of threading it through callers or asking users to repeat it; pass it explicitly only when purity, loops, locks, or a pinned snapshot require it.
- Limit change scope to the packages named in the task; note follow-up work for other packages separately.
- Write functions as `function` declarations or arrow functions; one destructured object argument for 3+ parameters; return `Success<T>` / `Failure<string>` (`success()` / `failure()` from `@lumpcode/core`) for expected failures.
- Keep source files under 300 effective lines (`npm run lint`); split by responsibility rather than letting files grow.
- Prefer clear naming and small functions over comments: remove redundant or narrating comments; keep concise JSDoc and genuinely non-obvious "why" comments only.
- Use tagged types (`Tagged<Base, Tag>` from `@lumpcode/core`) for non-interchangeable domain primitives (session ids, command tags, context/lump/branch names, paths) instead of plain `string`.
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
| `packages/apps/cli-meta` | `lumpcode`: primary user install (`npm i -g lumpcode`), `lumpcode` bin and root re-exports of `cli-utils` and `recipes` |
| `packages/apps/cli` | `@lumpcode/cli`: the CLI implementation (ncc bundle, no library entry). Docs in `DOCS/<section>/<page>.md`, rendered by the website |
| `packages/apps/cli/cli-types`, `cli-utils` | Published authoring types and `define*` helpers; prefer `cli-utils` |
| `packages/recipes` | `@lumpcode/recipes`: recipe factories and kit |
| `packages/apps/dashboard` | Private: read-only worker dashboard served by `lumpcode dashboard` |
| `packages/apps/website` | Private: lumpcode.com (Nuxt), landing and `/docs` |
| `.lumpcode/` | This repo's own lumps (`backlog`, `qol`, `bugfixes`, `docs`, `ideasToBacklog`, `autoTriage`, `bugHunter`, `polisher`, `writer`, `trimmer`, `presetSmoke`, abstraction pair). They import from `lumpcode` only, pinned to a nightly in `.lumpcode/package.json` (not the workspace packages they change); `npm run lumps:install`, bump with `npm run lumps:pin-nightly` |

- Build order: `core → cli-types → cli-utils → recipes → dashboard → cli → lumpcode` (`npm run build` via Turborepo; `website` and `@lumpcode/ui` use their own scripts).
- Checks: `npm run check-types`, `npm run lint` (`-- --fix` to auto-fix), `npm run test -w=<package>`, and `npm run test:e2e:ci -w=@lumpcode/cli` after bundle or worker changes.
- Dev helpers: `npm run website` serves the site; `npm run worktree -- <branch>` creates `.worktrees/<branch>` (copies `.env` files, runs `npm i`); see [GIT-FLOW.md](GIT-FLOW.md) (linear history: squash PRs into `dev`, fast-forward `main` for releases).

## What not to do

- Do not write that Lumpcode opens pull requests. The CLI stops at `git push`; opening a PR is opt-in (`openPr` in a lump's `finish`).
- Do not add a status store beside git. Marker commits on the remote are the only source of truth.
- Do not document `login` or `logout` as operator commands, nor internal implementation names (`LumpExecution`, `supervisor`, `orchestrator`, `executor`, `due item`, internal queues) in user-facing docs, website, dashboard, or CLI human output — only expose types/terms importable from `lumpcode` or real config/CLI identifiers (internals belong solely on `DOCS/reference/how-lumpcode-works.md`).
- Do not import another command's `main` module from a command; shared logic goes in a CLI util.
- Do not run `git init` for fixtures outside `os.tmpdir()`.
- Do not store unrelated secrets or VM config under `~/.lumpcode`.

## Learned User Preferences

Continual learning appends new preferences here. `update-memory` moves durable ones into `.agents/memory/` and removes them from this list.

## Learned Workspace Facts

Continual learning appends new facts here. `update-memory` moves durable ones into `.agents/memory/` and removes them from this list.
