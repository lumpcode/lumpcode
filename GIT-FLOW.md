# Git flow

How we integrate work on `dev` and ship releases on `main` with a linear history.

## Branches

| Branch | Role |
|--------|------|
| `dev` | Integration branch. Day-to-day development lands here. |
| `feat/*`, `fix/*`, `chore/*`, `lump/*` | Short-lived work branches. Open PRs into `dev` (or `feature/*` for an umbrella). |
| `ver/X.Y.Z` | Optional stabilization branch before a release. Bugfixes only. |
| `main` | Production releases only (deploys `lumpcode.com`). Tagged with `vX.Y.Z`. |

| Tag | On | Effect |
|-----|----|--------|
| `vX.Y.Z` | `main` | Stable release (GitHub Release; npm `latest` via `scripts/publish-npm.mjs`). |
| `nightly-<YYYYMMDD>-<HHMMSS>-<shortsha>` | `dev` | Publishes all packages as `0.0.0-nightly.…` under the npm `nightly` dist-tag. Never moves `main` or `latest`. |

## Day to day

Rebase feature branches onto `dev` as needed:

```bash
git checkout feat/my-thing
git rebase dev
```

Open a PR into `dev` and land it with **Squash and merge** (or **Rebase and merge** for a clean multi-commit feature PR). Do not use **Create a merge commit** on `dev`.

### Lumpcode markers when squashing

Lumpcode reads `LUMP: <lumpName> - <contextName>` markers anywhere in the full commit message (`%B`), so squash merges work as long as those lines stay in the squash message:

- Keep GitHub's squash default set to **Pull request title and commit details** (see [GitHub settings](#github-settings)) so multi-commit lump PRs preserve every `LUMP:` line automatically.
- For large `feature/*` → `dev` umbrella PRs that hold multiple `lump/backlog/<ticket>` commits, confirm every `LUMP:` line remains in the squash body before merging — or land the umbrella with **Rebase and merge** so each squashed ticket commit keeps its own message untouched.

## Release (`vX.Y.Z`)

### Standard release (fast-forward `main` to `dev`)

Because `dev` stays linear and `main` stays an ancestor of `dev`, a normal release fast-forwards `main` to a green `dev` commit — zero merge commits on `main` and no `main` → `dev` back-merge needed:

```bash
git fetch origin
git checkout main
git pull --ff-only origin main
git merge --ff-only origin/dev
git push origin main
```

Then tag on `main`:

```bash
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

Pushing `v*` triggers the GitHub release workflow (creates a GitHub Release with generated notes; no binary assets). Publish npm separately with `node scripts/publish-npm.mjs`.

### Stabilization branch (`ver/X.Y.Z`) or hotfix on `main`

Use `ver/X.Y.Z` only when you need a release freeze while `dev` keeps moving, or a patch release off an older tag:

1. Cut `ver/X.Y.Z` from the target `dev` commit (or from `main` for a hotfix).
2. Land bugfixes on `dev` first via normal squash PRs, then `git cherry-pick` those commits onto `ver/X.Y.Z`.
3. Fast-forward `main` to `ver/X.Y.Z` (or cherry-pick onto `main` for a patch release) and tag `vX.Y.Z`.
4. If a commit landed on `ver/X.Y.Z` or `main` before `dev`, cherry-pick it into a PR targeting `dev` instead of creating a `main` → `dev` merge commit.

*(Only fall back to a merge commit into `main` if `main` and `dev` diverged and cannot fast-forward; once resolved, return to linear fast-forwards.)*

## Nightly builds from `dev`

Maintainers can publish any green `dev` commit as an installable prerelease (`npm i -g lumpcode@nightly`):

```bash
npm run nightly
```

The `Publish nightly` workflow refuses a tag that is not on `dev`, whose SHA does not match, or whose commit has no green `ci` check. Versions are stamped in CI only; nothing is committed. Then move this repo's worker and `.lumpcode` pin to it ([Dogfood a nightly](packages/apps/cli/DOCS/publishing.md#dogfood-a-nightly)). Setup and rules: [`packages/apps/cli/DOCS/publishing.md`](packages/apps/cli/DOCS/publishing.md#nightly-builds-dev).

## GitHub settings

To keep history linear without manual vigilance:

- **Pull Requests → Allow squash merging:** enabled, with **Default commit message** set to **Pull request title and commit details**.
- **Pull Requests → Automatically delete head branches:** enabled.
- **Rulesets (`dev`):** enable **Require linear history** (blocks merge commits while allowing squash and rebase).
- **Rulesets (`main`):** enable **Require linear history** and allow maintainers to fast-forward `main` to a green `dev` commit (GitHub's PR UI does not offer a fast-forward merge button).

## Rules

**Do**

- Squash and merge PRs into `dev` (or Rebase and merge for multi-commit PRs), keeping `LUMP:` marker lines intact.
- Fast-forward `main` to a green `dev` commit for releases, then tag `vX.Y.Z` on `main`.
- Land hotfixes on `dev` and cherry-pick onto `ver/X.Y.Z` or `main` when a release branch diverges.

**Do not**

- Use **Create a merge commit** for PRs into `dev` or `feature/*`.
- Drop `LUMP: <lumpName> - <contextName>` lines when editing a squash commit message.
- Rewrite published history on `dev` or `main` (breaks release/nightly tags, open PRs, worker remote refs, and website sitemap `<lastmod>`).

## Summary

```
feat/*, lump/* ──squash──► dev ──fast-forward──► main ──tag vX.Y.Z
```

Linear history on both `dev` and `main`.
