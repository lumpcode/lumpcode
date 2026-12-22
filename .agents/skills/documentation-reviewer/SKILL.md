---
name: documentation-reviewer
description: Reviews Lumpcode CLI documentation in packages/apps/cli/DOCS for concision, coverage gaps, and quality relative to sibling docs and product behavior. Use when improving CLI DOCS markdown, auditing a specific file in that folder, or when the user invokes documentation review for packages/apps/cli/DOCS.
disable-model-invocation: true
---

# Documentation reviewer (CLI DOCS)

Review Markdown under `packages/apps/cli/DOCS` for concision, accuracy, and coverage gaps. If the user did not name a target file (e.g. `reference/commands.md`), ask which file to review first.

## Instructions

1. **Scope**: Read the target file in full and skim sibling files in `packages/apps/cli/DOCS` for overlap, terminology consistency, and missing cross-links.
2. **Product alignment**: Spot-check CLI / `@lumpcode/core` behavior so the doc matches shipped code (without exposing internal file paths or symbols an operator does not need).
3. **Style**: Plain language, camelCase long options matching CLI flags, proportional edits over wholesale rewrites.

## Output

1. **Concision** — redundancies, duplicated DOCS prose, shrinkable tables/lists, places to link instead of inline.
2. **Coverage** — expected topics missing, stale/ambiguous areas, brief additions.
3. **Improvements** — concrete structure, heading, example, terminology, and cross-link edits.
