---
name: polisher
description: >-
  Land one cohesive, behavior-preserving structural polish (high-complexity
  function decomposition, circular-dependency break, or module-level clarity
  and error-message pass) and write the PR report. Use when the polisher lump
  runs.
disable-model-invocation: true
---

# Polisher

Land one cohesive, high-impact behavior-preserving improvement in product code. Aim for a real maintainability win (breaking down a complex function, breaking a circular dependency, or tightening a messy module), not a 3-line cosmetic rename.

## Discovery

Start by running `npx fallow health` (and `npx fallow dead-code` for circular dependencies) to find real complexity hotspots and circular dependency cycles in production code (ignore test files in `fallow health` output). Check any `## Pending review` PRs included in the prompt first and pick a different module/area so you do not duplicate an open PR.

## What to pick

Pick the **highest-impact** cohesive polish inside one package or module family:

- **Decompose a high-complexity production function**: split a long or deeply nested function (e.g. high cyclomatic/cognitive complexity in `fallow health`) into small, well-named, single-responsibility helpers while keeping source files under 300 effective lines (`npm run lint`).
- **Break a circular dependency cycle**: untangle a real import cycle between production modules cleanly without inventing speculative indirection.
- **Module-level clarity & error-message pass**: clarify misleading names, tangled branching, contradicting comments, and unhelpful operator error strings across an entire command or utility module (not just a single line).

The change preserves observable behavior. CLI error wording may become clearer and more actionable when still accurate.

Leave these for the other lumps:

- A defect with a repro (`bugHunter` / `bugfixes`)
- Website, `packages/apps/cli/DOCS/`, and README wording (`writer`)
- Unused code, unused deps, and tautological tests (`trimmer`)
- Cross-module reusable utilities across multiple call sites (`abstractionFinder`)
- A new capability, a new flag, or a new config field

`packages/core`, `packages/recipes`, `packages/apps/cli`, `packages/apps/cli/cli-types`, `packages/apps/cli/cli-utils`, and `packages/apps/dashboard` are in bounds. The website and `packages/libs/ui` are out of bounds.

## Minimum-impact bar

Do not open a trivial nit PR (such as renaming a single local variable or tweaking one comment). If you cannot find a meaningful structural polish or clear module-level improvement outside pending PRs, leave the working tree completely clean (do not edit any files and do not write the PR report) and stop.

## PR report format

Write the PR report to the scratch path named in the prompt before you finish (it becomes the GitHub PR body and is not committed). A reviewer should be able to merge from the PR description alone:

```markdown
# <one line>

## What changed
Which function/cycle/module was polished and how (include before/after complexity or cycle info when applicable).

## Why it is better
Concrete readability, maintainability, or operator-clarity win, and why behavior is preserved.

## Checks
Which package tests and checks passed.
```

Keep it concise (about one screen).

## Check

Run the test script of each package you edit. The lump then runs `npm run build && npm run check-types && npm run lint` and all workspace unit tests. Fix any failure without widening the change.
