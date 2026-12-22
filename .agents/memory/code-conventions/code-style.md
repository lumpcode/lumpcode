# Code style

- **Functions & types**: declare with `function` or arrow functions (avoid `<Type>function` casts); use one destructured object arg for 3+ params; return `Success<T>` / `Failure<string>` (`@lumpcode/core`) for expected failures; brand non-interchangeable primitives with `Tagged<Base, Tag>` at module boundaries; one type per file in `packages/core/src/types/` separate from default implementations.
- **Lint & file limits (`eslint.config.mjs`, `npm run lint`)**: covers `core`, `cli`, `cli-types`, `cli-utils`, `recipes`, `dashboard`. Enforces sorted imports/exports, consistent type imports, 2-space single-quote semicolons, and `max-lines` excluding blanks/comments (**300** source, **500** tests).
- **Simplicity**: start from the naive implementation; avoid speculative wrappers, adapters, or one-caller abstractions (keep single-caller helpers inline and extract only when real duplication proves the need).
- **Comments**: prefer clear names over comments; no narrating comments or banners; keep concise JSDoc and non-obvious "why" comments only.
- **Execution & loading**: pass `cwd` to `execAsync` / `child_process` instead of `cd … &&`; resolve dynamic `import()` eagerly at config load; enforce each guard at one canonical layer (avoid duplicating checks across wrappers).
- **Scope**: limit edits to requested packages; note cross-package follow-ups separately.
- **Package layouts**:
  - `@lumpcode/recipes`: reuse `@lumpcode/core` / `@lumpcode/cli-utils` (lift CLI helpers into `cli-utils` rather than duplicating); one folder per kit helper `src/kit/<name>/{main.ts,index.ts,unit.test.ts}` (flat under `kit/`, barrel-exported); one folder per recipe `src/recipes/<name>/`; cross-function type tests at `{kit,recipes}/*.types.test.ts`.
  - `@lumpcode/cli`: flat concern folders under `src/utils/<name>/{main.ts,index.ts}`; shared test helpers under `src/testing/`; commands never import another command's `main.ts` (shared command logic goes in a util with explicit `Success`/`Failure`).
