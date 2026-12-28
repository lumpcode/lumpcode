# Distribution

How Lumpcode is installed, resolved, and bundled.

### Install & package boundaries
- **Only documented install**: `npm i -g lumpcode` (Node 22+, `packages/apps/cli-meta`). ESM with `exports["."].default` (so CJS `createRequire` resolves it); `@lumpcode/cli-utils` and `@lumpcode/recipes` exports must stay disjoint (`packages/apps/cli-meta/unit.test.ts`). Internal dependencies pin exact versions via `scripts/npm-packages.mjs`.
- **No native binaries or backend**: no SEA/curl installers (`backlog/keep/stable-native-binaries` parked); no Lumpcode backend or hosted worker service.
- **Boundary rules** (`packages/apps/cli/src/packageBoundaries.unit.test.ts`): `@lumpcode/cli` depends on `@lumpcode/core` only and never imports `@lumpcode/cli-utils`, `@lumpcode/recipes`, `@lumpcode/cli-types`, or `lumpcode` (even as string literals in runtime source); `@lumpcode/cli-types/dist/index.d.ts` must not import `zod`.

### Authoring imports & editor types
- User lumps import `'lumpcode'` only (`utils/resolveAuthoringPackage` resolves a project-installed copy first, else `LUMPCODE_LIBRARY_DIR` set by the `lumpcode` bin, so projects need no `package.json`). `@lumpcode/*` imports require a project install and otherwise fail. Version mismatches emit `authoringVersionWarnings`.
- Repo lumps under `.lumpcode/` import `'lumpcode'` from the nightly pinned in `.lumpcode/package.json`, never the workspace packages under development (`DOCS/publishing.md`).
- **Editor types** (`packages/apps/cli/src/utils/writeAuthoringTypes/main.ts`): `ensureLumpcodeTsconfig` writes `.lumpcode/tsconfig.json` once when missing (`paths: { lumpcode: ['../node_modules/lumpcode', './.types/lumpcode'] }`); `writeAuthoringTypes` mirrors `lumpcode` + nested `@lumpcode/*` `.d.ts` into gitignored `.lumpcode/.types/` keyed by `.version`. `setup` never runs `npm install`.

### Packaging & bundle quirks
- `bin/lumpcode.js` spawns current Node with `dist/index.js`; `postinstall` installs presets and skips in CI, monorepo dev (`src/root.ts` present), missing `dist/`, or `--ignore-scripts`.
- `build:bundle` runs ncc (CJS output) + terser line-wrap (`scripts/wrapMinifiedBundle.mjs`) and ships schemas/presets in `dist/`; `ensurePresetCommandsInstalled` reads presets from `dist/presets/commands`, else the dev source tree.
- Use `lodash/camelCase` (not `lodash-es`) for CJS compatibility; `esbuild` is externalized and loaded via `import('esbuild')`.
