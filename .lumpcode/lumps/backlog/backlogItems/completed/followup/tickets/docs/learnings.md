# Learnings

## Expected
`desc.yml` (stage `directImpl`, no ticket `requirements.md` / `testPlan.md` / `expect.yml`; the parent `followup/requirements.md` is the contract, row 7 "Captured") asked for:
- a followup author guide covering listeners, `followup()` returning within the 5-minute init timeout, `workspacePath` / `projectRoot` vs `import.meta.url`, filtering `push: false` contexts of scheduled lumps through `listFollowups`, `lock`, `git`, `once`, `state`, `branch.isClosed()`, `close` / `onClose`, `followup-list`, `followup-close`, `openPr`, `listenPrComments`, context and followup-lifetime ephemeral sessions, host lifecycle, discovery-slot config load, transcript appending, and what survives a restart;
- a config reference entry, worker docs, `.agents/memory` updates, and aligned followup/session wording in the workflow guide without duplication;
- the coordinator lump example from `keep/coordinator-lump/pattern.md`. The umbrella's last acceptance criterion says that example must be shown to work with the shipped APIs, either in tests or in this ticket.

## Landed
Working tree only; the marker commit does not exist yet.
- New canonical page `packages/apps/cli/DOCS/author/followups.md` ("Write a followup"): a first followup (`openPr` + `listenPrComments`), when one starts, an input table, listeners and the 5-minute return limit, files and paths, sessions, lock, git (the `- LUMP followup:` suffix, `ofCommit`, refusing writes once closed), once and state, closing (reasons, `close()`, `followup-close`, the close sequence, handlers run at least once), the PR kit, lumps that push nothing with `listFollowups` filtering, the coordinator example, and "On the worker" (host, config load and branch-gone fallback, worktree recreation, crashes and relaunch backoff, a table of what survives a restart, dormant, stop/restart, logs).
- Reference: `reference/commands.md` gets a new `## Followups` section (`followup-list`, `followup-close <id>`), the `followup <id>` worker-log process, and a note that `clean` skips branches a followup holds. `config/lump.md` gets a `followup` field row and adds `git` to the workflow signature. `config/types.md` gets a `## Followup` block and adds `git` to `WorkflowInput`.
- Alignment, as links rather than repeated text: `author/workflows.md` (lifespans, what ends a session, ephemeral names, after-push pointer, followup `once`), `author/recipes.md` (kit rows), `start/worker.md` (a `## Followups` section, and the fact that `stop` does not stop followups), `start/run.md` (worktree kept for a followup), `start/observe.md` (transcript appending), `DOCS/README.md`, website `docsNav.ts`.
- Tests: `packages/recipes/src/kit/followupDocs.types.test.ts` type-checks every `config.ts` block in the guide against the `lumpcode` sources, coordinator included. `packages/apps/website/app/utils/docsLinks.unit.test.ts` adds a canonical-anchor test for the followup topics and checks that the workflow guide, config, commands and worker pages link to the guide. The TS probe moved to `packages/recipes/src/kit/testing/semanticErrors.ts`, and `prKit.types.test.ts` now reuses it.
- Memory: new `.agents/memory/domain/followup.md`, indexed in `domain/AGENTS.md`. Pointers added in `domain/worker.md`, `domain/workspaces.md`, `domain/recipes.md`, `ontology/worker.md`, `ontology/lump.md`, `ontology/AGENTS.md`. Canonical home and PR wording updated in `writing/docs.md`.
- `keep/coordinator-lump/pattern.md`: the "Becomes" row now points to the guide's example and its type test.
- Checks: `npm run lint`, `check-types -w=@lumpcode/recipes`, `test -w=@lumpcode/recipes` (201 passed), `test -w=@lumpcode/website` (37 passed).

## Gap
- The coordinator example uses `listFollowups` alone as its "registered" check. The pattern also has its own JSON registry file. Dropping the file is safe because the followup record is written before the executor completes its queue file, so the context reservation covers the gap. It is one global coordinator short of the pattern: the global coordinator on `dev` is described in one sentence, not shown.
- `openPrPostTeardown` / `postTeardownWorkspace*` remain documented as before. Removing them belongs to the top-level `remove-post-teardown-hook` ticket.

## Adjustments
- The type test caught that the pattern's sketch `contexts` returning `[{ name }]` does not compile, because `Context` requires `variables`. The docs examples return `{ name, variables: {} }`.
- Command-heading anchors containing `<id>` disagree between `docsLinks.unit.test.ts` heading slugs and the renderer. Links therefore target `reference/commands.md#followups`, not the `followup-close <id>` heading.
