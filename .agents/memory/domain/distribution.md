# Distribution

How the CLI is installed and packaged: npm, launcher, postinstall.

- **Only install**: `npm install -g @lumpcode/cli` (Node 22+); unscoped `lumpcode` meta package optional, not user-documented. No SEA or native binaries, no curl installer (removed by backlog `drop-sea-binaries`; `stable-native-binaries` in `IDEAS.yaml` stays blocked)
- Recipe-based JS/TS configs need resolvable `@lumpcode/recipes` and `@lumpcode/cli-utils` under the project (global CLI does not provide package resolution) — add them to the day-to-day repo's `package.json` before the first push so a dedicated clone's `npm install` gets them; non-JS repos use a minimal root `package.json` + `npm install`, or skip recipes and write plain `config.json`/`config.js`
- `bin/lumpcode.js` always spawns the current Node with `dist/index.js`; `--version` reads `package.json` via static import in `main.ts`; `clean` removes `dist/` only; `bin/` holds only the launcher (same for `packages/apps/cli-meta/bin/lumpcode.js`)
- `postinstall` reinstalls the agent presets and downloads nothing — skips in CI, monorepo dev (`src/root.ts` present), missing `dist/`, or `--ignore-scripts`
- `build:bundle`: minified ncc bundle then format-only terser wrap (`max_line_len` 120) so uncaught errors do not dump a one-line bundle (`scripts/wrapMinifiedBundle.mjs`; skipped by `build:dev`); schemas and presets ship in `dist/`, located by `resolveBundledAssetPath` (bundled path, else dev source path)
- ncc emits CJS — use `lodash/camelCase` not `lodash-es`; `build:bundle` externalizes `esbuild`, which the CLI loads through `import('esbuild')` (JS API, so esbuild plugins are available)
