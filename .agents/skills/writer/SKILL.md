---
name: writer
description: >-
  Audit one full operator doc page, README, or website page against the real
  codebase, fix every stale, wrong, missing, or unclear part on that page, and
  write the PR report. Use when the writer lump runs.
disable-model-invocation: true
---

# Writer

Pick **one full page** of public documentation or site copy, verify every technical claim on it against the real 0.12 codebase, and fix every inaccuracy, stale reference, broken link, missing operator detail, or unclear section on that page in one cohesive PR.

## Where

- `packages/apps/cli/DOCS/` — the operator manual (the site renders these files)
- `packages/apps/website/` — landing and site chrome
- Root or package `README.md` files

Read `.agents/memory/writing/` (`docs.md`, `website.md`, and `articles.md` when you touch `articles/`) and follow it. In particular: a lump is a software factory; a context is a unit of work; review is a pull request the operator merges; the CLI stops at `git push` (opening a PR is opt-in via `openPr` in `finish`); and **public surface only** — outside `DOCS/reference/how-lumpcode-works.md`, only use code/type names importable from `lumpcode` (plus real config keys, CLI flags, and error codes). Never copy internal implementation names (`LumpExecution`, `supervisor`, `orchestrator`, `executor`, `due item`, `due/execution queue`, `followup host`) from source code into operator docs.

Check any `## Pending review` PRs included in the prompt first and pick a different page so you do not duplicate an open PR.

## Procedure

1. Choose one page that has real drift or clarity issues (prioritize pages covering 0.12 features: worker, groups, followups, workflows, agents/presets, config schemas, commands, troubleshooting, and migration).
2. Cross-check every command name, flag, default, config field, schema path, file path, and cross-link on that page against the actual source in `packages/apps/cli/src/`, `packages/core/src/`, and `packages/recipes/src/`.
3. Fix every stale 0.11 claim (e.g. old daemon terms, removed flags/fields), leaked internal implementation term (move or link internals to `DOCS/reference/how-lumpcode-works.md`), wrong default, missing essential operator fact, dead link, and muddy or redundant paragraph on that page. Update closely coupled cross-links on sibling pages only when needed to stay consistent.
4. If you edit `packages/apps/website/`, verify `npm run typecheck -w=@lumpcode/website` passes.

Leave product code, config behavior, and new features to the other lumps. Leave docs changes that need a new product decision out of scope.

## Minimum-impact bar

Do not churn phrasing on a page that is already accurate and clear. If your audit finds no real factual drift, missing operator detail, broken link, or concrete clarity problem worth a PR, leave the working tree completely clean (do not edit any files and do not write the PR report) and stop.

## PR report format

Write the PR report to the scratch path named in the prompt before you finish (it becomes the GitHub PR body and is not committed):

```markdown
# <scope>: <short summary, <= 72 chars total as commit subject>

## Page audited
Path of the page audited and what source files/schemas it was verified against.

## Fixes made
Bullet list of concrete inaccuracies, stale 0.11 claims, missing details, broken links, or clarity issues fixed.
```

Keep it concise (about one screen).
