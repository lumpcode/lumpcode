# Build and release

### Worktrees, CI & E2E
- **`npm run worktree -- <branch> [start-point]`** (`scripts/add-worktree.sh`): creates `<main>/.worktrees/<branch>`, copies `.env*`, runs `npm i` and `npm i --prefix .lumpcode` when `.lumpcode/package.json` exists.
- **Local debug**: `build:dev` (no `.d.ts`, unminified ncc + sourcemaps) + `NODE_OPTIONS='--enable-source-maps' node dist/index.js`.
- **Git flow**: see root `GIT-FLOW.md` (linear history: squash PRs into `dev`, fast-forward `main` to `dev` for `vX.Y.Z` releases; cherry-pick hotfixes instead of merge commits; GitHub squash default set to "Pull request title and commit details" so `LUMP:` markers survive).
- **Build & CI (`.github/workflows/build-cli.yml`)**: `npm run build` (`turbo.json`) builds 7 workspace packages (`packageManager` in root `package.json` required by Turborepo; `DOCS/**`, tests, and `website`/`ui` excluded). `unit-test` runs `npm ci --prefix .lumpcode`, builds, `check-types`, `lint`, `test:scripts`, and package tests; `build-ubuntu` runs `test:e2e:ci` on every code change, while `build-macos` runs only on `main` (PRs/pushes) and `v*` tags (native Windows dropped from CI). `ci` is the sole required ruleset check (`Dev-Protection`, `Main-Protection`, `feature branches: ci required`); it gates `unit-test` + `build-ubuntu` everywhere and also gates `build-macos` on `main`/tags. Daily macOS coverage on `dev` runs in `.github/workflows/build-macos.yml` (`schedule` + `workflow_dispatch`) so hosted macOS runner capacity outages don't fail PRs into `dev`. Website deploys separately (`.github/workflows/deploy-website.yml`).
- **E2E (`packages/apps/cli/src/e2e/`)**:
  - `npm run test:e2e -w=@lumpcode/cli -- <filter>` (fast/targeted); `test:e2e:fast` (no worker); `test:e2e:worker` (real worker); **`npm run test:e2e:ci -w=@lumpcode/cli`** rebuilds the bundle (always run before a PR after bundle/worker changes).
  - Harness sets `LUMPCODE_TEST_WORKER_INTERVAL_MS=2000` (undocumented) and cleans up via `useE2eProjects({ stopWorkerOnTeardown: true })`.
  - **ncc `createRequire` trap**: ncc rewrites bare `createRequire(x)` to its own bundle `require`, which breaks in `dist/index.js` while passing unit tests. Always use `import nodeModule from 'node:module'; nodeModule.createRequire(x)`.

### npm publish & nightlies
- **Publishable `package.json`**: include `repository` (`lumpcode/lumpcode`), `homepage`, and `keywords`; ship `scripts/postinstall.mjs` + `dist/installPresetCommands.mjs` in `@lumpcode/cli`'s `files`. Smoke-test with `npm run build` before `npm-pack-postinstall.unit.test.mjs`.
- **Versioning**: all 6 packages share one version (`node scripts/set-npm-versions.mjs --patch`), exact internal deps (`scripts/npm-packages.mjs`). Publish via `scripts/publish-npm.mjs` (refuses prereleases on `latest`; OIDC skips `npm whoami`).
- **Nightlies**: `npm run nightly` (`scripts/tag-nightly.mjs`) tags green `dev` commits as `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>` → `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>` (`scripts/nightly-release.mjs`, `.github/workflows/publish-nightly.yml`). Push a new tag rather than re-running an older tag.
- **Root scripts**: one `package.json` script per tool; forward flags with `--`.

### Breaking-change gate
- Only versions shipped to npm (`npm view lumpcode versions`) count as breaking; nightlies and unreleased `dev` do not.
- Change/remove unreleased APIs and on-disk/git formats (commit markers, trailers, records) directly with no compatibility shims, parsers for the old form, warnings, migration notes, or "legacy" mentions in code, docs, or tests. Shipped breaking changes follow the release plan (`0.11` warn → `0.12` fail naming replacement).

### Worker VM scripts
- `npm run azure-daemon-vm` / `hetzner-daemon-vm` (`scripts/{azure,hetzner}-daemon-vm/deploy.mjs`): keep `"daemon"` naming for existing `~/.config/{azure,hetzner}-daemon-vm/` state compatibility. Provision SSH + VM only; clone, `project-setup`, and `start` stay on-box.
