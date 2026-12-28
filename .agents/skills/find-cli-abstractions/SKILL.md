---
name: find-cli-abstractions
description: 'Find one new reusable abstraction (util or test helper) hidden in duplicated logic across packages/apps/cli, name it well, and write an implementation-ready PRD with its fully typed definition. Use when asked to find/propose an abstraction, DRY up the CLI, or extract a util/test helper. Not for domain features, cross-package refactors, or code outside packages/apps/cli.'
argument-hint: '[area/pattern to focus on] — optionally the backlogItems dir path (containing todo/ and completed/)'
---

# Find CLI Abstractions

Scan `packages/apps/cli` for **one substantial repeated pattern** and produce a typed PRD for a **util** (production or mixed call sites) or **test helper** (test/e2e call sites only). Do not edit source code.

## Modes

- **Interactive (default)**: no backlog path given — print the full PRD inline; create/modify no files.
- **File mode**: caller supplies a `backlogItems` dir (`todo/` + `completed/`). Check both folders first to avoid re-proposing, then write `todo/<name>/{desc.yml,requirements.md}` using that exact path.

## Pick & classify

Aim for multi-step blocks (validation → transform → persist, fixture setups, polling loops, near-identical handlers) spanning several lines across **3+ sites** when possible.

- **Util** (`packages/apps/cli/src/utils/<name>/{main.ts,index.ts,unit.test.ts}`, re-exported in `utils/index.ts`): any call site is production code.
- **Test helper** (no dedicated unit test): all call sites are `*.test.ts`, `**/testing/**`, or `e2e/**`. Shared → `packages/apps/cli/src/testing/<name>.ts` (`testing/index.ts`); single-owner → `<owner>/testing/<name>.ts`.

### Hard constraints
- Real duplication (≥ 2 sites), confined strictly to `packages/apps/cli`, with meaningful net line savings (not a 1–2 line wrapper or code relocation).
- Name matches `^[a-zA-Z0-9_-]+$` (verb-first: `getX`, `formatX`, `isX`, `writeX`, `waitForX`, `makeX`) and does not collide with `utils/index.ts`, `testing/index.ts`, colocated `testing/`, or `todo/`/`completed/`.
- Follow CLI style: destructured object arg for 3+ params; `Success<T>` / `Failure<string>` where sibling utils do.

### Fix the source, not its callers
When the duplicated block exists only to adapt an existing util's output (unwrapping a nested result, stringifying an error no caller inspects, defaulting an option every caller passes), do not propose a wrapper. Propose changing that util's own signature, and list its other call sites so they adapt too. A wrapper beside the primitive leaves two ways to do the same thing and hides the awkward contract instead of removing it. For example, `withGitCommonDirLock` returned `Success<Success<T> | Failure<string>> | Failure<BusyError | string>`, and every caller unwrapped it the same way. The fix was to make it return `Success<T> | Failure<string>`, not to add a `runUnderGitLock` that unwraps it.

## Procedure

1. Scan `packages/apps/cli` (focusing on any area argument) and pick the highest-impact candidate meeting every constraint.
2. Check whether the pattern is caller-side glue around one util's return shape. If it is, the PRD changes that util (see "Fix the source, not its callers"). Otherwise classify util vs test helper, verify name uniqueness, list every call site (`file:line`), and estimate net lines removed.
3. Deliver the PRD inline (interactive) or write `todo/<name>/{desc.yml,requirements.md}` (file mode).

### `desc.yml` (file mode)

```yaml
name: <name>
task: >-
  <repeated pattern + proposed name + affected areas, in prose>
priority: <max existing todo/completed priority + 1, or 1 if empty>
# dependsOn: [<name>, ...]   # optional
```

### `requirements.md` template

```markdown
# <name>

## Problem / repeated pattern
<what is duplicated, file:line list, why it is the same logic>

## Classification
util | test helper | change to existing util — <one-line justification>
Target file(s): <target paths + barrel export>

## Fully typed definition
\`\`\`typescript
export function <name>(/* typed params */): <ReturnType> { /* ... */ }
\`\`\`

## Before -> after example
\`\`\`typescript
// Before (representative site)
...
// After
...
\`\`\`

## Affected call sites
- path/to/file.ts:Lx — <before → after>

## Estimated lines saved
<removed across call sites minus new non-test file lines>

## Non-goals
- <out of scope; packages/apps/cli only>

## Acceptance criteria
- [ ] New file(s) at target path(s) and barrel export (or the existing util's signature changed, with every caller updated)
- [ ] All listed call sites refactored
- [ ] Meaningful net line reduction across call sites
- [ ] util only: unit test in utils/<name>/unit.test.ts
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
```
