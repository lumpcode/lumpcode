# Requirements: Nightly builds from dev

| Field | Value |
| --- | --- |
| **Backlog** | `nightly-builds` · priority **18** · feature |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Manual requirements** | `manualRequirements.md`: security setup an operator must complete outside the repo before the first nightly tag |
| **Packages** | Repo root (`scripts/`, `.github/workflows/`), `packages/apps/cli/DOCS/publishing.md`, `GIT-FLOW.md`. No runtime package code changes |

This file is the **canonical contract** for this item.

## Problem statement and motivation

Testing Lumpcode changes from `dev` today means a local build or cloning the worker tree. There is no installable artifact of `dev` that an operator can put on a machine or worker and update later. We want an opt-in prerelease channel published from `dev`:

1. Plain `npm i -g lumpcode` must always resolve to the stable `latest` release.
2. `dev` builds must be installable on demand, multiple times a day, identified by the exact commit they came from.
3. Publishing must not require a long-lived npm token or trust a non-`dev` commit.

Decided after grilling on 2026-12-19.

## Goals

1. A pushed git tag on a `dev` commit publishes all six npm packages as a unique nightly version under the `nightly` dist-tag.
2. `latest` is never moved by a nightly build.
3. The published version traces back to one exact `dev` commit and one UTC build time, and sorts chronologically.
4. Only commits on `dev` whose required `ci` check passed can publish, and only with npm OIDC trusted publishing.
5. Re-running a nightly tag is resumable: packages already published at that version are skipped, missing ones are published.
6. Operator docs describe install, tagging, security setup, and accumulation.

## Non-goals

- Pruning, unpublishing, or deprecating old nightly versions. All nightly versions stay on npm, like other canary channels; `npm unpublish` is not used.
- Separate `-nightly` package names. The stable package names carry the nightly dist-tag.
- Changing the stable `v*` release flow, GitHub Releases, or `scripts/publish-npm.mjs` default `latest` publishing.
- Changing preset or authoring-types version-keyed folders. Each new CLI version still creates its own folder; nightly versions accumulate there as well (a few KB each, current behavior).
- Scheduled/cron nightlies, `workflow_dispatch`, or automatic publishing on push to `dev`.
- Changing version numbers in `dev` commits; stamping happens in the CI working copy only.

## Use cases

1. As a maintainer, I tag a fresh `dev` commit with a `nightly-…` tag and push it, and a few minutes later `npm i -g lumpcode@nightly` installs that exact build on a laptop or worker.
2. As a user on stable, `npm i -g lumpcode` still installs `latest`; nightly versions never become the default.
3. As a maintainer, a tag on a `main` commit, a commit with a failing/missing `ci` check, or a tag whose SHA does not match the commit fails the workflow with no package published.
4. As a maintainer, if a publish fails halfway, re-running the same tag publishes only the packages still missing at that version.

## Key decisions

| # | Decision |
| --- | --- |
| 1 | Git tag grammar: `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>`, UTC timestamp, 7 lowercase hex chars of the tagged commit's SHA. Example: `nightly-20261219-143205-abc1234`. |
| 2 | npm version for all six packages: `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>`. Example: `0.0.0-nightly.20261219-143205.sha-abc1234`. The `sha-` prefix guarantees a valid semver alphanumeric prerelease identifier even if the short SHA is all digits (no leading-zero numeric identifier). |
| 3 | npm dist-tag is `nightly`. `latest` is never targeted by nightly publishing. |
| 4 | All six packages publish at the same nightly version in dependency order: `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, `@lumpcode/recipes`, `@lumpcode/cli`, `lumpcode`. Internal `@lumpcode/*` / `lumpcode` dependency versions are rewritten to the exact nightly version in the CI working copy. Nothing is committed or pushed back to `dev`. |
| 5 | Version stamping happens before building, so the bundled CLI's `--version` and package metadata report the nightly version. |
| 6 | Authentication is npm OIDC trusted publishing with a GitHub `nightly` environment, one trusted-publisher entry per package. No `NPM_TOKEN` or other publishing secret is added. |
| 7 | Publish gate: tag matches the grammar, tag short SHA equals the first 7 chars of the tagged commit SHA, tagged commit is an ancestor of `origin/dev`, and the tagged commit has a completed check run named `ci` with conclusion `success`. All checks run before any build/publish step. |
| 8 | Trigger is `push` of tags matching `nightly-*` in a dedicated workflow. No schedule and no manual dispatch. Publishes are serialized by a concurrency group. |
| 9 | Versions are never pruned. Re-running the same tag detects already-published versions and skips them, preserving resumability. |
| 10 | One canonical helper owns nightly tag parsing and version derivation; workflow YAML and publish code do not duplicate the grammar. |

## Proposed behavior and UX

### Operator tag command

```bash
git tag "nightly-$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=7 HEAD)"
git push origin "nightly-$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=7 HEAD)"
```

(Docs will show a form that computes the tag once, e.g. assigning it to a shell variable, so the two timestamps cannot differ.)

### Install

```bash
npm i -g lumpcode@nightly        # nightly installed build
npm i -g lumpcode                # unchanged: stable latest
```

### Workflow: `.github/workflows/publish-nightly.yml`

| Property | Contract |
| --- | --- |
| Trigger | `on.push.tags: ['nightly-*']` only |
| Job environment | `nightly` |
| Permissions | `contents: read`, `checks: read`, `id-token: write`; no write permissions |
| Concurrency | Fixed group (e.g. `nightly-publish`), `cancel-in-progress: false`, so two tag pushes never race the dist-tag |
| Checkout | Tag ref with full history (`fetch-depth: 0`) to test ancestor against `origin/dev` |
| Gate order | Validate tag + SHA match + ancestor of `origin/dev` + green `ci` check run for `GITHUB_SHA`; any failure exits nonzero before build and publish |
| Node/npm | Node 22, npm CLI >= 11.5.1 (required for trusted publishing) |
| Publish | Stamp all six packages to the derived version, build, `npm publish --tag nightly --access public` in dependency order |
| Result | Failure mid-publish leaves already-published packages on npm; re-running the same tag skips them and publishes the rest |

The workflow must not use any long-lived npm secret. OIDC token exchange is configured on npmjs.com per package (see `manualRequirements.md`).

### Canonical tag helper: `scripts/nightly-release.mjs`

One module owns:

- `parseNightlyTag(tag, commitSha) -> { ok: true, version, timestamp, shortSha } | { ok: false, error }`
  - validates the tag grammar (`nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>`), UTC timestamp shape, 7 lowercase hex chars;
  - rejects when `shortSha !== commitSha.slice(0, 7)`;
  - rejects malformed timestamps (e.g. impossible date/time) with a clear message;
  - returns the derived npm version `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>`.
- CLI mode (e.g. invoked from the workflow with `GITHUB_REF_NAME` and `GITHUB_SHA`) that prints the version on success or the error and exits nonzero.

The workflow calls this helper instead of re-implementing the tag regex in shell.

### Publish script: `scripts/publish-npm.mjs`

Extended CLI contract (existing flags keep their behavior):

```
node scripts/publish-npm.mjs [--dry-run] [--tag <dist-tag>] [--version <semver>]
                             [--packages <ids>] [--ignore-packages <ids>]
```

| Flag | Contract |
| --- | --- |
| `--tag <dist-tag>` | Dist-tag passed to `npm publish --tag <dist-tag>`. Default `latest` (unchanged behavior). |
| `--version <semver>` | Validates semver; rewrites every selected package's `version` and internal dependencies between selected packages to that exact version in the working tree before building. With all six selected (the nightly path), all six package versions and all internal exact dependencies become that version. Never commits. |
| `--dry-run` | Still builds and packs tarballs; with `--version` and `--tag`, shows the stamped version without publishing. |
| Guard | If the effective version is a prerelease (contains `-…`) and the effective tag is `latest` (including the default when `--tag` is omitted), exit nonzero before building/publishing with a message naming the required explicit tag. |
| Existing | `--packages`, `--ignore-packages`, build order, skip-if-version-already-on-registry, and `--help` keep working. `--help` documents the new flags. |

### Docs

`packages/apps/cli/DOCS/publishing.md` gets a "Nightly builds (dev)" section covering install, tag naming and command, OIDC trusted publishing setup for the six packages + `nightly` environment, gate rules, accumulation/no-pruning, and the `--tag` / `--version` script flags. `GIT-FLOW.md` mentions the `nightly-…` tag convention on `dev` in its branches/tags table or release notes.

## Technical approach

| Path | Change |
| --- | --- |
| `scripts/nightly-release.mjs` (new) | Canonical tag parser/validator and version derivation; CLI mode for workflow use |
| `scripts/nightly-release.unit.test.mjs` (new) | Unit tests for the parser/version mapping/CLI exit behavior |
| `scripts/publish-npm.mjs` | Add `--tag`, `--version`, prerelease/`latest` guard, stamping before build, update help text; reuse shared package selection and dependency rewrite rules |
| `scripts/publish-npm.unit.test.mjs` or existing script test location (new/updated) | Tests for arg parsing, stamping all six package versions + internal deps, prerelease `latest` rejection, dry-run, skip-published |
| `.github/workflows/publish-nightly.yml` (new) | Tag-triggered workflow: checkout, validations, Node/npm setup, build, trusted publish under `nightly` environment |
| `packages/apps/cli/DOCS/publishing.md` | Nightly section |
| `GIT-FLOW.md` | Nightly tag convention |
| `.lumpcode/lumps/backlog/backlogItems/todo/nightly-builds/manualRequirements.md` | Already present; operator security checklist |

Ordered steps:

1. Add the canonical nightly tag helper and its unit tests.
2. Extend `scripts/publish-npm.mjs` with `--tag`, `--version`, stamping, and the `latest` guard; keep existing `latest` behavior when flags are omitted.
3. Add the `publish-nightly.yml` workflow using the helper, minimal permissions, environment `nightly`, concurrency lock, ancestor and `ci` gate, and `--version`/`--tag nightly`.
4. Update operator docs.
5. Verify locally with `--dry-run` on a fake nightly version (stamping + packing), and confirm no `dev` files are modified outside the CI/working copy.

## Testing strategy

| Level | What it proves |
| --- | --- |
| Unit (`scripts/nightly-release.unit.test.mjs`) | Accepts valid `nightly-YYYYMMDD-HHMMSS-shortsha`; derives exact version with `sha-` prefix; rejects wrong prefixes, missing/short/long/uppercase SHA, non-hex SHA, bad timestamps, and SHA not matching commit; CLI exits nonzero with message on bad input and prints version on good input |
| Unit (`scripts/publish-npm` tests) | `--tag` is forwarded to publish; `--version` stamps all six `package.json` versions and exact internal deps before build; `--dry-run` publishes nothing and leaves no committed changes; prerelease version + `latest`/default tag exits nonzero before build; non-prerelease stable behavior unchanged; rerun with all versions already on npm skips all packages |
| Verification (manual/CI) | Workflow rejects a tag on a non-`dev` commit, a mismatched SHA tag, and a commit whose `ci` check is not success, before publishing; a valid tag publishes all six under `nightly` while `latest` remains on the stable version |

Existing tests must not change their default expectations for `publish-npm.mjs` when no new flags are passed.

## Docs updates

| Document | What changes |
| --- | --- |
| `packages/apps/cli/DOCS/publishing.md` | Add nightly channel: install `lumpcode@nightly`, tagging (UTC timestamp + short SHA), trusted publisher setup and GitHub environment summary, validation gates, accumulation/no pruning, `--tag`/`--version` script usage |
| `GIT-FLOW.md` | Add `nightly/*` or `nightly-…` tag convention on `dev` and that it never moves `main`/`latest` |

## Manual requirements

Before the first nightly publish, an operator must complete `manualRequirements.md` in this folder: npm OIDC trusted publisher entries for all six packages, the `nightly` GitHub environment restricted to `nightly-*` tags, tag creation protection, token cleanup, and verification. The workflow must fail cleanly without publishing if these are missing.

## Acceptance criteria

1. A `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>` tag pushed on a `dev` commit whose `ci` check passed publishes all six packages at `0.0.0-nightly.<YYYYMMDD>-<HHMMSS>.sha-<shortsha>` under dist-tag `nightly`; `npm i -g lumpcode@nightly` installs it; `lumpcode --version` reports the nightly version.
2. `npm dist-tag ls` shows `latest` unchanged on the last stable version before and after a nightly publish.
3. Tag format errors, SHA/tag mismatch, a tagged commit not on `dev`, or a missing/failed `ci` check fail the workflow before any package is published, with a clear message.
4. Publishing uses OIDC trusted publishing with the `nightly` environment and no `NPM_TOKEN` secret; workflow permissions are exactly `contents: read`, `checks: read`, `id-token: write`.
5. Re-running a completed nightly tag skips already-published versions; a partially published version resumes the remaining packages.
6. `scripts/publish-npm.mjs --version <prerelease>` without a non-`latest` `--tag` exits nonzero before building; existing invocation with no new flags still publishes `latest` as before.
7. One module (`scripts/nightly-release.mjs`) owns tag parsing and version derivation; no duplicate tag grammar exists in workflow YAML or other scripts, and unit tests cover it.
8. `DOCS/publishing.md` and `GIT-FLOW.md` describe install, tagging, security setup, and version accumulation; `manualRequirements.md` lists all required manual security steps.
9. No nightly version is unpublished or pruned, and no change is committed back to `dev` by the nightly workflow.
