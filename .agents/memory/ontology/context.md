# Context

One unit of work inside a lump (a file, a group of files, a ticket — never "one file" or "one PR" by definition; `numberOfContextsPerBranch` batches several on one branch). Type: `Context` (`packages/core/src/types/Context.ts`).

- **Identity**: `name` is unique per lump and matches `^[a-zA-Z0-9_-]+$` because it appears in branch names and marker commits.
- **Variables & options**: `variables` is a plain JSON object read as `context.variables.X`. Optional `options.priority` (lower runs first) and `options.dependsOnContexts` (cross-lump refs use `<lumpName>/<contextName>`, mapped by `makeGitCommitMessageFnFromLumpName`).
- **Validation & sourcing**: `validateContexts` (`packages/core/src/helpers/validateContexts/main.ts`); sourcing rules in `domain/context-sourcing.md`; status in `ontology/context-status.md`.
