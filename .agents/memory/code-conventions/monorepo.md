# Monorepo

npm workspaces (**not** pnpm) on Node 22, TypeScript, Commander.js, Zod (CLI only), Vitest.

- **Published packages**:
  - `packages/core` (`@lumpcode/core`): loop engine (`runLump`). Must never depend on `zod` (broke external recipe resolution outside the bundle).
  - `packages/apps/cli-meta` (`lumpcode`): primary user install (`npm i -g lumpcode`), `lumpcode` bin + root re-exports of `@lumpcode/cli-utils` and `@lumpcode/recipes`.
  - `packages/apps/cli` (`@lumpcode/cli`): CLI ncc bundle from `root.ts` (no library entry).
  - `packages/apps/cli/cli-types` (`@lumpcode/cli-types`): authoring types + `define*`.
  - `packages/apps/cli/cli-utils` (`@lumpcode/cli-utils`): preferred consumer-facing barrel (re-exports `cli-types` + runtime helpers).
  - `packages/recipes` (`@lumpcode/recipes`): recipes + kit (`@lumpcode/cli-utils` imports only).
- **Private apps/libs**: `packages/apps/dashboard` (bundled into CLI), `packages/apps/website` (Nuxt, see `writing/website.md` & `code-conventions/website-and-dashboard.md`), `packages/libs/ui` (WIP).
- **Repo dogfooding**: `.lumpcode/` imports `lumpcode` only from `.lumpcode/package.json` (`domain/repo-lumps.md`).
