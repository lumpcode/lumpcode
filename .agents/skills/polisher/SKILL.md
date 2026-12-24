---
name: polisher
description: >-
  Land one small behavior-preserving polish in the product code and write the
  PR report. Use when the polisher lump runs.
disable-model-invocation: true
---

# Polisher

Land one small improvement in the product code. One change, then stop.

## What to pick

A sharp edge an operator or a later editor hits: a name that lies, an error string that hides the next step, a branch that is harder to follow than the code around it, a comment that contradicts the code and should be deleted or corrected.

Check any `## Pending review` PRs included in the prompt first and pick a different area so you do not duplicate an open PR.

The change keeps the observable behavior. CLI output wording may change when the new wording is clearer and still true.

Leave these for the other lumps:

- A defect with a repro (`bugHunter` / `bugfixes`)
- Website, `packages/apps/cli/DOCS/`, and README wording (`writer`)
- Unused code and tests that cannot fail (`trimmer`)
- A new capability, a new flag, or a new config field

Stay inside one package when you can. `packages/core`, `packages/recipes`, `packages/apps/cli`, `packages/apps/cli/cli-types`, `packages/apps/cli/cli-utils`, and `packages/apps/dashboard` are in bounds. The website and `packages/libs/ui` are out of bounds.

## PR report format

Write the PR report to the scratch path named in the prompt before you finish (it becomes the GitHub PR body and is not committed). A reviewer should be able to merge from the PR description alone:

```markdown
# <one line>

What changed, why it is better, and which package tests you ran.
```

Keep it to one screen.

## Check

Run the test script of each package you edit. The lump then runs `npm run build && npm run check-types && npm run lint` and all workspace unit tests. Fix any failure without widening the change.
