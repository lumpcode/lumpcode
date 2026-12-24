# Context sourcing

How a lump discovers contexts via `contexts` (`Contexts` in `packages/core/src/types/Contexts.ts`).

- **`contexts` shape**: literal `Context[]` or a function of `ContextsInput` (`{ projectRoot, discoveryBranch, lumpVariables, trigger, files }`). Never perform setup inside `contexts` (it runs in shared discovery slots). `projectRoot` is the loaded tree (discovery slot when planning, project root in shared mode; dedicated executors reuse the planned `Context[]` without re-calling `contexts`).
- **Lazy `files()`**: walks git-known paths (`getCodeBasePaths`) on the first call only, caches the promise per evaluation, and throws `CodeBasePathsError` on git failure.
- **Sourcing & caching**: `sourceContexts` (`packages/core/src/helpers/sourceContexts/main.ts`) is the single entry point validating via `validateContexts`. `getToDoContextList` converts only `CodeBasePathsError` to `Failure` (rethrowing author errors); `planLumpFromJsConfig` and dynamic `baseBranch` convert any throw to `Failure`. `memoizeContextsFn` caches a function `contexts` once per `RunLumpInput` (cleared on rejection).
- **Kit helpers** (exported from `lumpcode`):
  - `fromPathTemplate(map, { options })`: `{NAME}` captures with `$upperFirst`, `$camelCase`, `$pascalCase`, `$kebabCase`, `$snakeCase`, `$lowerCase`; keeps a context when every placeholder key matches.
  - `matchFiles(fn)`: called per file/dir; matching `name`s shallow-merge variables/options (later wins, first fixes order).
- **TypeScript & branch scoping**: write `contexts` before `workflow` in `defineConfig` so `context.variables` infers `CV`. Branch discovery filters lumps only; per-branch context filtering belongs in `contexts` (`discoveryBranch`) or a recipe's `resolveItem`.
- Legacy 0.11 sourcing fields were removed in 0.12.0 (`validateLumpJsConfigFields`).
