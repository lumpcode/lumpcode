# Manual requirements: Nightly builds security setup

These steps happen outside the repository (npmjs.com, GitHub repository/org settings) and must be completed by an operator with owner/admin access before the first `nightly-…` tag is pushed. The workflow must fail cleanly without publishing anything until they are in place.

## 1. Configure npm OIDC trusted publishing (six packages)

On npmjs.com, for **each** of these six packages:

- `@lumpcode/core`
- `@lumpcode/cli-types`
- `@lumpcode/cli-utils`
- `@lumpcode/recipes`
- `@lumpcode/cli`
- `lumpcode`

Go to the package's **Settings → Trusted publishing** (or Publishing access) and add a GitHub Actions trusted publisher with:

| Field | Value |
| --- | --- |
| Publisher | GitHub Actions |
| Organization or user | `lumpcode` |
| Repository | `lumpcode` |
| Workflow filename | `publish-nightly.yml` (exact filename, no `refs/…` or folder path) |
| Environment name | `nightly` (must match the workflow's `environment: nightly`) |
| Allowed actions | Publish (`npm publish`) only, if the form offers a choice |

Checklist:

- [ ] All six packages have the trusted publisher above.
- [ ] No GitHub `NPM_TOKEN` secret (repository, environment, or org) is added for this workflow; OIDC is the only publish credential.
- [ ] If an old `NPM_TOKEN` / npm automation token exists for this repo or its owners, remove the GitHub secret and revoke the token on npmjs.com after OIDC works.
- [ ] Once OIDC publishing works, consider setting each package's publishing access to require 2FA and disallow token-based publishes, so only the trusted workflow can publish.
- [ ] Verify npm CLI in CI resolves to >= 11.5.1 (trusted publishing requirement); the workflow must fail before publish otherwise.

## 2. Create the GitHub `nightly` environment and restrict it to nightly tags

In GitHub repository **Settings → Environments → New environment**, create `nightly`.

- [ ] Deployment branches and tags: select **Selected branches and tags**, allow **only tags** matching `nightly-*`; add no branch rules.
- [ ] Do not require reviewers if nightlies must publish unattended (adding a reviewer is optional if manual approval per nightly is wanted).
- [ ] Add no environment secrets (OIDC needs none).
- [ ] Confirm the workflow job declares `environment: nightly` and permissions limited to `contents: read`, `checks: read`, `id-token: write`; no write permissions.

This environment rule is the security boundary that stops the trusted publisher from being usable by workflows triggered from other branches/tags.

## 3. Protect nightly tags and verify repo prerequisites

- [ ] Add a repository ruleset (or tag protection rule) for tags matching `refs/tags/nightly-*` that restricts tag creation and deletion to maintainers/admins. Only maintainers should be able to trigger a publish.
- [ ] Verify `dev` branch ruleset still requires the status check named `ci`. The nightly workflow's gate checks for a successful `ci` check run for the tagged commit; if the required check is renamed, update `.github/workflows/publish-nightly.yml` in the same change.
- [ ] Confirm the repository is public (required by the current npm OIDC/provenance setup) and that the six npm packages are public.
- [ ] Confirm only trusted maintainers have owner/publish access to the six packages on npmjs.com.

## 4. Verify before relying on it

- [ ] Push one test `nightly-…` tag on a recent `dev` commit whose `ci` check is green.
- [ ] The `publish-nightly.yml` run succeeds and its log shows OIDC authentication, not token authentication.
- [ ] `npm view lumpcode dist-tags --json` shows `nightly` pointing at the new `0.0.0-nightly…` version and `latest` unchanged.
- [ ] Repeat the check for `@lumpcode/cli`, `@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, and `@lumpcode/recipes`.
- [ ] `npm i -g lumpcode@nightly` in a clean HOME/prefix installs the nightly build and `lumpcode --version` reports the nightly version.
- [ ] Push a throwaway tag to a non-`dev` commit (or a mismatched SHA tag) and confirm the workflow fails before publishing; delete the throwaway tag afterward.

## 5. Per-nightly operator step

Only maintainers create and push tags:

```bash
tag="nightly-$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=7 HEAD)"
git tag "$tag"
git push origin "$tag"
```

Never run `scripts/publish-npm.mjs --version <nightly version>` without `--tag nightly`; the script refuses prerelease versions with `latest`, but the tag and workflow are the intended path.
