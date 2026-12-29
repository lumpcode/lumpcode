---
name: trimmer
description: >-
  Remove one cohesive, high-impact slice of dead code, unused exports/files,
  unused dependencies, dead legacy remnants, or unnecessary indirection, and
  write the PR report. Use when the trimmer lump runs.
disable-model-invocation: true
---

# Trimmer

Remove one cohesive, meaningful slice of code or bloat the repo does not need. Aim for substantial net line reduction (roughly 40–250 net lines removed, or removing an entire dead file, wrapper layer, or unused dependency) while keeping the PR focused and easy to review.

## Discovery

Start by running `npx fallow dead-code` (or per workspace, e.g. `npx fallow dead-code -w @lumpcode/cli --format json`) to see the highest-impact dead clusters instead of grabbing the first small symbol you spot. Check any `## Pending review` PRs included in the prompt first and pick a different module/area so you do not duplicate an open PR.

Note that `fallow` flags dynamically loaded entrypoints (`.lumpcode/`, `packages/apps/cli/src/presets/commands/*.js` lifecycle exports) and public package surfaces — always verify callers and entrypoints before deleting.

## What to pick

Pick the **highest-impact** cohesive trim in one package or module family:

- **Dead-code cluster sweep**: remove all proven-unused internal files, exports, types, helpers, and dead barrel re-exports within one directory or utility/testing family (e.g. `packages/apps/cli/src/testing/`, `packages/apps/cli/src/e2e/harness/`, or one `src/utils/<area>/` cluster) in a single PR.
- **Unnecessary indirection / pass-through wrappers**: inline single-caller internal wrapper modules/helpers that add no abstraction value and delete the wrapper file plus its redundant test.
- **Dead 0.11 / legacy remnants**: unreachable branches, obsolete options/types, or leftover helpers superseded by the 0.12 worker/workflow rewrite.
- **Unused workspace dependencies**: proven-unused `dependencies` / `devDependencies` in workspace `package.json` files.
- **Dead fixtures and tautological tests**: unused fixture files or tests that cannot fail (asserting `true`, stubbing the unit under test and asserting the stub, or duplicating the implementation).

Prove every deletion. Search the repo for each symbol and its string name, and read the callers. "I think this is unused" is not enough.

## Leave in place

- Any documented CLI flag, JSON schema field, recipe export, or published package export (`@lumpcode/core`, `@lumpcode/cli-types`, `@lumpcode/cli-utils`, `@lumpcode/recipes`, `lumpcode`), even when this repo has a single caller.
- Any hook, preset command lifecycle export (`createSession`, `sessionExists`, `deleteSession`, `command`, `presentOutput`), or operator command that external callers invoke.
- Anything you can only "prove" by guessing that a dynamic import or string-built path never hits it.
- Explicit 0.12 migration guards/warnings (`legacyDaemonConfigWarning`, `removedCliNames`, `legacyDaemonProcesses`) unless superseded.

`packages/core`, `packages/recipes`, `packages/apps/cli`, `packages/apps/cli/cli-types`, `packages/apps/cli/cli-utils`, and `packages/apps/dashboard` are in bounds.

Behavior of what remains stays the same. A deletion that changes observable CLI or library behavior is a bugfix or a polish, not a trim.

## Minimum-impact bar

Do not open a tiny noise PR. If the best cohesive trim you can prove deletes fewer than ~30 net lines and does not remove a full file, wrapper layer, or dependency, leave the working tree completely clean (do not edit any files and do not write the PR report) and stop.

## PR report format

Write the PR report to the scratch path named in the prompt before you finish (it becomes the GitHub PR body and is not committed):

```markdown
# <scope>: <short summary, <= 72 chars total as commit subject>

## What was removed
Bullet list of files/symbols/dependencies removed and approximate net lines deleted.

## Proof it was unused
`fallow` findings and searches/callers checked to verify nothing (including public exports and dynamic loaders) depended on it.

## Checks
Which package tests and checks passed.
```

Keep it concise (about one screen).

## Check

Run the test script of each package you edit. The lump then runs `npm run build && npm run check-types && npm run lint` and all workspace unit tests.
