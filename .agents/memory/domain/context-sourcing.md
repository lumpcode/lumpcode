# Context sourcing

How a lump finds its contexts: one `contexts` field (`Contexts` in `packages/core/src/types/Contexts.ts`).

- `contexts` is a literal `Context[]` or a function of `ContextsInput` (`projectRoot`, `discoveryBranch`, `lumpVariables`, `trigger`, `files()`) returning one. `projectRoot` is the tree the config was loaded from: the discovery slot when planning, the execution worktree when executing. `contexts` is a deterministic read, never a place for setup (it runs in shared discovery slots)
- `files()` is lazy: the repo walk (git's tracked and untracked files, ignored ones left out) runs on the first call only, cached for that evaluation; a function that never calls it never walks the repo
- Kit helpers return a `contexts` function, exported from `lumpcode` (`packages/apps/cli/src/utils/`): `fromPathTemplate(map, { options })` (path templates with `{NAME}` / `$modifier{NAME}`; a context is kept when every key with a placeholder matched; `options(context)` replaces the old per-context options hook) and `matchFiles(match)` (one call per file; same name merges variables and options shallowly, later match wins, first match fixes the order). A JSON file is read in a plain function
- Variables are any JSON values, validated per context when `contexts` returns; names stay `[A-Za-z0-9_-]+`
- `defineConfig` infers the context variables from `contexts` and passes them to `workflow`; TypeScript infers in source order, so an inline `contexts` function comes before `workflow`
- The four old sourcing fields were removed in 0.12.0 (`REMOVED_IN_0_12`): present, they fail the load and the message names `contexts` and the helper that replaces each (`REMOVED_IN_0_12`)
- Daemon/CLI discovery matching selects lumps only; per-branch context filtering belongs in the author's `contexts` (`discoveryBranch`) or a recipe's `resolveItem`
