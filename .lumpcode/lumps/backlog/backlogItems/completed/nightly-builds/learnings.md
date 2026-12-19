# Learnings

## Expected

`desc.yml` (one `impl` stage, priority 18) and `requirements.md` (no `testPlan.md` or `expect.yml` on this item) asked for an opt-in nightly channel from `dev`:

- A pushed `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>` tag publishes all six packages at `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>` under the `nightly` dist-tag. `latest` never moves.
- `.github/workflows/publish-nightly.yml` is tag-triggered only. It runs in the `nightly` environment with `contents: read`, `checks: read`, `id-token: write`, and a fixed concurrency group. Before any build it checks the grammar, that the SHA matches, that the commit is an ancestor of `origin/dev`, and that the commit has a green `ci` check run. It publishes with npm OIDC trusted publishing (npm >= 11.5.1, no `NPM_TOKEN`).
- `scripts/nightly-release.mjs` is the one owner of tag parsing and version derivation (`parseNightlyTag` plus a CLI mode). It has unit tests.
- `scripts/publish-npm.mjs` gets `--tag` and `--version`. It stamps versions before building and refuses a prerelease on `latest`. Calls with none of the new flags behave as before. It gets unit tests.
- Docs: a "Nightly builds (dev)" section in `DOCS/publishing.md` and the tag convention in `GIT-FLOW.md`.

## Landed

Working-tree change. The marker commit does not exist yet.

- `scripts/nightly-release.mjs` (new): `parseNightlyTag(tag, commitSha)` returns `{ ok, version, timestamp, shortSha }` or `{ ok: false, error }`. It rejects impossible UTC dates and times, and SHA mismatches. CLI mode reads its arguments or `GITHUB_REF_NAME` / `GITHUB_SHA`.
- `scripts/nightly-release.unit.test.mjs` (new): valid tags, the all-digit short SHA, malformed tags, impossible timestamps, SHA mismatch, and CLI exit codes and output.
- `scripts/npm-packages.mjs`: now owns the version rewrite rules: `rewritePackageVersions` (exact internal deps between selected packages), `isValidSemver` and `isPrereleaseVersion`.
- `scripts/set-npm-versions.mjs`: uses the shared `rewritePackageVersions`. Its behavior and output are unchanged, and the existing tests pass.
- `scripts/publish-npm.mjs`: adds `--tag` (default `latest`, always passed to `npm publish`), `--version`, the prerelease/`latest` guard (checked before `whoami` and before any build) and updated `--help`. The dry run lists each stamped `name@version`, and the install hint follows the dist-tag.
- `scripts/publish-npm.unit.test.mjs` (new): runs the script against a fixture repo with a fake `npm` on `PATH`. Covers default `latest`, stamping before build, `--tag` forwarding, dry run, the guard (both default and explicit `latest`), invalid flags, a full skip on rerun, a partial resume, `--packages` stamping and `--help`.
- `.github/workflows/publish-nightly.yml` (new): the gates as specified. The `ci` check is read with `gh api …/check-runs?check_name=ci`, and the job upgrades npm to `^11.5.1` and checks the version. Then `npm i`, and `publish-npm.mjs --tag nightly --version <derived>` with `ENV: prod`.
- `packages/apps/cli/DOCS/publishing.md`: the "Nightly builds (dev)" section (install, tagging, gates, security setup, reruns and accumulation, script flags) and a link from the helper-script block.
- `GIT-FLOW.md`: a tag table (`vX.Y.Z` vs `nightly-…`) and a "Nightly builds from `dev`" section.

Verified: `npm run test:scripts` (74 tests), `npm run check-types`, and a real `publish-npm.mjs --dry-run --tag nightly --version 0.0.0-nightly.20261219-143205.sha-abc1234`. All six tarballs carried the nightly version. `lumpcode` pinned exact nightly deps, the packed CLI's `--version` printed the nightly version, and every `package.json` was restored afterwards. The workflow has not run against GitHub or npm yet: that needs `manualRequirements.md` done first.

## Gap

- `--version` also restores every stamped `package.json` when the script exits. The requirements only said "never commits". This keeps a local dry run from leaving a dirty tree.
- Under GitHub Actions with an OIDC token, `publish-npm.mjs` skips `npm whoami`, which fails without a token. The requirements did not mention this, but trusted publishing needs it.
- The prerelease/`latest` guard also refuses a committed prerelease version when `--version` is not passed, which follows the "effective version" wording.
- The workflow gets the tagged commit with `git rev-parse refs/tags/<tag>^{commit}` and does not rely on `GITHUB_SHA`, so annotated tags work too. It also checks that `HEAD` is that commit.
- `scripts/npm-packages.mjs` and `scripts/set-npm-versions.mjs` changed, though the technical approach table did not list them. This is the "reuse shared … dependency rewrite rules" step: the rewrite moved into the shared catalog.

## Review

Problems found and fixed:

- **Ctrl-C left the nightly stamp in the tree** (implementation error). The restore ran on `process.on("exit")` only. Node fires no `exit` event when it dies on SIGINT or SIGHUP, so interrupting a local `--version` run during the build left all six `package.json` files at `0.0.0-nightly…`, one `git commit -a` away from `dev`. Fix: `scripts/publish-npm.mjs` registers SIGINT/SIGHUP listeners while the stamp is in place. Terminal signals also kill the npm child, so the script exits through the restore handler.
- **An interrupted `npm view` counted as "not on the registry"** (implementation error, exposed by the fix above). With a signal listener, the parent survives Ctrl-C. `isVersionPublishedOnRegistry` read the killed child as "not published", and the script would have gone on to `npm publish`. Fix: `npm()` exits as soon as a child is killed by a signal. Test: `Ctrl-C during npm run|view restores every stamped package.json and publishes nothing` in `scripts/publish-npm.unit.test.mjs`. The script runs in its own process group, and the fake npm sends SIGINT to the group. Both cases fail without the fix, and the `view` case also fails with the listener alone. `kill -9` cannot be handled, so the docs give the restore command.
- **The docs link to `manualRequirements.md` would break on landing** (implementation error). `publishing.md` pointed at `backlogItems/todo/nightly-builds/`, and the item moves to `completed/` after `impl`. It now points at `completed/`.
- **Dist-tag order across runs was undocumented** (spec gap). Decision 8 serializes runs, but GitHub keeps only one waiting run per concurrency group, so a third tag push cancels the waiting one. Also, re-running an older tag after a newer one published moves `nightly` back for every package it publishes. The spec has resumable reruns (goal 5) and also implies that `lumpcode@nightly` is the newest build (use case 1). Refusing superseded tags would break goal 5, so the docs now say this and tell operators to push a new tag rather than re-run an old one. No gate was added.

Checked and sound:

- Gate order: the grammar, SHA, `origin/dev` ancestry and green `ci` checks all run before `npm i`, build and publish (`publish-nightly.yml`). The tagged commit comes from `refs/tags/<tag>^{commit}` and `HEAD` is checked against it.
- The `ci` check: `check-runs?check_name=ci` uses GitHub's default `filter=latest`, so a re-run that failed after an earlier success is not hidden by that earlier run. Every push to `dev` produces `ci` (`build-cli.yml` sets `code=true` on push).
- Injection: the tag reaches the shell only through `$GITHUB_REF_NAME` in quotes. `${{ steps.nightly.outputs.version }}` is built by the regex in `nightly-release.mjs` and cannot carry shell characters.
- Permissions are exactly `contents: read`, `checks: read`, `id-token: write`. There is no `NPM_TOKEN`, the environment is `nightly`, the concurrency group is fixed with `cancel-in-progress: false`, and npm >= 11.5.1 is enforced before publishing.
- A single grammar owner: no tag regex exists outside `scripts/nightly-release.mjs`. The workflow calls its CLI. Its tests cover all-digit SHAs, impossible dates, uppercase and length errors, SHA mismatches and CLI exit codes.
- `latest` guard: it runs before `whoami` and before any build, both with the default tag and with an explicit `latest`, and it also catches a committed prerelease. Calls without the new flags still publish `latest` in order, now with an explicit `--tag latest` (same effect).
- Resumability: a full rerun skips all six packages, and a partial rerun publishes only the missing ones. Both are tested against the stamped version, because `getLocalVersion` reads the file after stamping.
- Nothing is committed: stamping touches only the working tree, the workflow has no write permission, and the restore is tested for normal exit, dry run and Ctrl-C.
- Nothing outside the change breaks a rule it adds. The CLI, core and recipes do no semver comparison or registry lookup that a `0.0.0-nightly` version would trip. `ENV: prod` matches the stable tag build in `build-cli.yml`. `set-npm-versions.mjs` keeps its output, and its tests pass on the shared rewrite.
- `npm i` (not `npm ci`) runs in a job that can mint an OIDC token. This matches `build-cli.yml`, and the spec is silent. Worth a follow-up hardening (`npm ci --ignore-scripts` then the builds), but it was not changed here.
