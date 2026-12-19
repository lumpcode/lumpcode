# Publishing `@lumpcode/*` and `lumpcode` to npm (operators)

Contributor and operator only notes for publishing from the monorepo. End users install via `npm i -g lumpcode` (see [README](../README.md)).

## Bump versions

Align all six publishable packages (`core`, `cli-types`, `cli-utils`, `recipes`, `cli`, `lumpcode`) and their internal dependencies. The script writes every internal dependency as an exact version (no `^`), so `lumpcode` of one release always pulls the CLI and library of that same release:

```bash
node scripts/set-npm-versions.mjs 0.0.1
node scripts/set-npm-versions.mjs --patch
```

Runs `npm install` at the repo root by default (pass `--no-install` to skip).

## Packages and order

Publish in dependency order:

1. `@lumpcode/core`
2. `@lumpcode/cli-types`
3. `@lumpcode/cli-utils`
4. `@lumpcode/recipes`
5. `@lumpcode/cli` (depends on `@lumpcode/core` only)
6. `lumpcode` (`packages/apps/cli-meta`: the documented install; its `bin` runs `@lumpcode/cli`, its root re-exports `cli-utils` and `recipes`)

Each `package.json` includes `publishConfig.access: public` for the first scoped public publish under the `lumpcode` org. The unscoped `lumpcode` package is public by default.

## Pre-publish verification

From the monorepo root:

```bash
export ENV=prod

npm run build -w=@lumpcode/core
npm run build -w=@lumpcode/cli-types
npm run build -w=@lumpcode/cli-utils
npm run build -w=@lumpcode/recipes
npm run build:bundle -w=@lumpcode/cli
npm run build -w=lumpcode

npm run test -w=@lumpcode/core
npm run test -w=@lumpcode/cli
npm run test -w=lumpcode
npm run test:e2e:ci -w=@lumpcode/cli

npm pack -w=@lumpcode/core
npm pack -w=@lumpcode/cli-types
npm pack -w=@lumpcode/cli-utils
npm pack -w=@lumpcode/recipes
npm pack -w=@lumpcode/cli
npm pack -w=lumpcode
```

Inspect tarballs: `dist/`, CLI `bin/`, `postinstall` scripts, `LICENSE`, README. The `lumpcode` tarball should contain `bin/lumpcode.js`, `dist/` (the re-export entry and its `.d.ts`) and metadata, and depend on `@lumpcode/cli`, `@lumpcode/cli-utils` and `@lumpcode/recipes` at the exact release version.

Or use the helper script (build + publish):

```bash
node scripts/publish-npm.mjs --dry-run   # build + pack only
node scripts/publish-npm.mjs             # build + publish (latest); skips packages whose version is already on npm
```

For the nightly channel (`--tag`, `--version`), see [Nightly builds (dev)](#nightly-builds-dev).

## Publish (`latest` tag)

`npm publish` without `--tag` sets the `latest` dist-tag. Plain `npm i lumpcode` and `npm i @lumpcode/cli` resolve to it.

```bash
npm login
npm whoami

npm publish -w=@lumpcode/core --access public
npm publish -w=@lumpcode/cli-types --access public
npm publish -w=@lumpcode/cli-utils --access public
npm publish -w=@lumpcode/recipes --access public
npm publish -w=@lumpcode/cli --access public
npm publish -w=lumpcode
```

Users install:

```bash
npm i -g lumpcode
npm i -D lumpcode   # optional: pins the version for one project
```

`npm update -g lumpcode` picks up new `latest` releases after you bump the version and publish again.

## Nightly builds (dev)

An opt-in prerelease channel built from `dev`. Plain `npm i -g lumpcode` keeps resolving to `latest`; a nightly never moves it.

```bash
npm i -g lumpcode@nightly   # latest nightly build of dev
npm i -g lumpcode           # unchanged: stable latest
```

### Tag a nightly

From a checkout on branch `dev` whose `ci` check is green, run:

```bash
npm run nightly
```

The helper fetches `origin/dev`, requires the current branch to be `dev` at exactly `origin/dev`, checks that HEAD has a completed `ci` check run with conclusion `success`, then creates and pushes the tag. It prints the tag, npm version and Actions URL.

To do it by hand instead (the workflow still validates the tag before publishing):

```bash
git checkout dev && git pull
tag="nightly-$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=7 HEAD)"
git tag "$tag"
git push origin "$tag"
```

The tag is `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>`: UTC time and the first 7 lowercase hex characters of the tagged commit. All six packages publish at `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>` (e.g. tag `nightly-20261219-143205-abc1234` gives `0.0.0-nightly.20261219-143205.sha-abc1234`), so versions sort by build time and name their commit; `lumpcode --version` reports it. `scripts/nightly-release.mjs` owns the grammar (`node scripts/nightly-release.mjs <tag> <commit-sha>` prints the version or the error).

### Dogfood a nightly

This repo dogfoods every nightly in two places that move together: its worker always runs the global `lumpcode@nightly`, and its own lumps (`.lumpcode/`) import from `lumpcode` only and load it from the nightly pinned in `.lumpcode/package.json`, not from the workspace packages they change: a broken recipe on `dev` does not break the worker that fixes it. Once a nightly has published, move the pin and the worker together:

```bash
npm run lumps:pin-nightly           # pins .lumpcode/package.json to the current nightly; commit it into dev
sudo npm i -g lumpcode@nightly      # on the worker, then `lumpcode restart`
```

When the pin and the worker's CLI differ, the worker logs that the project's `lumpcode` differs from the CLI. `npm run lumps:install` installs the pin (CI, `npm run worktree` and the worker's `refreshCommand` run it).

### What the workflow checks

`.github/workflows/publish-nightly.yml` runs on `nightly-*` tag pushes only (no schedule, no manual dispatch), one publish at a time. Before building, it fails with no package published when:

- the tag does not match the grammar or its date and time are impossible;
- the tag's short SHA is not the tagged commit's;
- the tagged commit is not an ancestor of `origin/dev`;
- the tagged commit has no completed `ci` check run with conclusion `success`.

It then stamps the six packages and their exact internal dependencies to the nightly version in the CI working copy, builds them, and publishes in dependency order with `--tag nightly`. Nothing is committed back to `dev`.

### Security setup (once)

Publishing uses npm OIDC trusted publishing. There is no `NPM_TOKEN` secret, and the job's permissions are `contents: read`, `checks: read`, `id-token: write`. Before the first tag, an owner sets up:

- on npmjs.com, a GitHub Actions trusted publisher on each of the six packages: repository `lumpcode/lumpcode`, workflow `publish-nightly.yml`, environment `nightly`;
- a GitHub environment `nightly` whose deployment rule allows only tags matching `nightly-*`, with no secrets;
- a tag ruleset restricting creation and deletion of `nightly-*` tags to maintainers;
- the `dev` ruleset still requiring the `ci` check (rename it in the workflow if the check is renamed).

The full checklist, including token cleanup and verification, is `manualRequirements.md` in the `nightly-builds` backlog item (`.lumpcode/lumps/backlog/backlogItems/completed/nightly-builds/`). Without the trusted publishers, the workflow fails at `npm publish`.

### Reruns and accumulation

Re-running the workflow for a tag is resumable: packages already on npm at that version are skipped and the missing ones publish. Nightly versions accumulate on npm and are never unpublished, pruned or deprecated.

Every publish moves `nightly` to the version it publishes. Runs wait for each other, but GitHub keeps only one waiting run: a third tag pushed while one run publishes and another waits cancels the waiting one. Do not re-run a tag once a newer nightly has published: the packages it publishes would move `nightly` back to the older build. Push a new tag instead.

### Script flags

`scripts/publish-npm.mjs` takes `--tag <dist-tag>` (default `latest`) and `--version <semver>`. `--version` stamps the selected packages and their internal dependencies between selected packages for that run only; every `package.json` is restored on exit, Ctrl-C included (a `kill -9` leaves the stamp: `git checkout -- '*package.json'`). A prerelease version on `latest` (including the default) exits before building. Check a nightly locally:

```bash
node scripts/publish-npm.mjs --dry-run --tag nightly --version 0.0.0-nightly.20261219-143205.sha-abc1234
```

## Remove a stale `beta` dist-tag

If packages were previously published with `--tag beta` and you no longer want that tag:

```bash
npm dist-tag rm @lumpcode/core beta
npm dist-tag rm @lumpcode/cli-types beta
npm dist-tag rm @lumpcode/cli-utils beta
npm dist-tag rm @lumpcode/recipes beta
npm dist-tag rm @lumpcode/cli beta
npm dist-tag rm lumpcode beta
```

## Agent skills (`lumpcode/skills`)

The public skill package is the GitHub repo [`lumpcode/skills`](https://github.com/lumpcode/skills). Install for users is `npx skills add lumpcode/skills`. skills.sh has no publish API; listing follows from that install.

Create the repo once (this script does not):

```bash
gh repo create lumpcode/skills --public --clone
```

In that clone, add a generic root `README.md` (install command + pointer at [lumpcode/lumpcode](https://github.com/lumpcode/lumpcode)) and copy this monorepo's Apache-2.0 `LICENSE`. Commit and push. Do not list individual skills in the README (the catalog may grow).

Source of truth is this monorepo (`.agents/skills/<id>/`). The allowlist is `scripts/public-skills.mjs`. Sync and push:

```bash
npm run publish-skills -- --dry-run
npm run publish-skills
```

`--repo <git-url>` overrides the default `https://github.com/lumpcode/skills.git` (used by tests against a local bare repo). The script replaces each catalog `destDir` and does not overwrite the skills-repo root `README.md` or `LICENSE`. It does not create the GitHub repo.

## Notes

- Publishable `package.json` files include `repository` (monorepo `directory` under `lumpcode/lumpcode` on GitHub).
- npm is the only distribution. CLI `postinstall` only reinstalls the agent presets; it downloads nothing. A `v*` tag creates a GitHub Release with generated notes and no assets.
- `prepublishOnly` runs builds: `core`, `cli-types`, `cli-utils` and `recipes` → `npm run build`; `cli` → `npm run build:bundle`; `lumpcode` → `npm run build` (`tsc` compiles `src/index.ts` to `dist/` with `.d.ts`), after `cli-utils` and `recipes` are built.
- Root monorepo package name is `lumpcode-monorepo` (private, not published) so the npm name `lumpcode` is reserved for `cli-meta`.
