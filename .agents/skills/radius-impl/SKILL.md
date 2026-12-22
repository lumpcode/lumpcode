---
name: radius-impl
description: >-
  Implements a change to match an existing expect.yml: listed files, per-file
  desc, +/- estimates, and create/update/delete symbols. Use when the user asks
  to implement an expect, code against expect.yml, or run /radius-impl.
disable-model-invocation: true
---

# Impl

Implement the scope contract in `expect.yml` (schema in `radius-expect` `/radius-expect`). Do not restate the plan or grow the change past the listed files. To measure drift after, use `/radius-drift`.

If there is no `expect.yml` (or legacy `blast.yml` with root paths + `change`), stop and send the user to `/radius-expect` — do not invent one and code in the same turn.

## Process

### 1. Resolve the expect
- Use the path the user named, else infer from conversation, branch, or open PR (`expect.yml` / `blast.yml`); ask once if ambiguous.
- Read the file in full before editing. Warn if another open `expect.yml`/`blast.yml` touches the same files (avoid parallel conflicts).

### 2. Read the listed files, then implement
Open every path in `files` and its named symbols first:

| Expect says | You do |
| --- | --- |
| Listed path | Create new files or edit existing ones per `desc`. |
| `create` / `update` / `delete` | Add, update, or remove that symbol in this file. |
| `-/+` | Expected size, not a budget — stay roughly within ~2× (`tests/` may run looser; barrels ~`+` 1–3). |

**Stay in scope**:
- Touch only listed files (plus a test or barrel that exists solely for a listed module).
- No drive-by lint, renames, unrelated docs, or rewriting `expect.yml`.
- If a listed path or symbol does not exist as assumed, stop and report it rather than expanding the slice.

### 3. Glance at fit, then stop
Run `git diff --numstat` (and `node ../radius-drift/scripts/check-expect.mjs --expect <path>` if present). If you touched an unlisted file, missed a listed path, or blew an estimate (≥ 2× and ≥ 20 lines off), fix it or state why you cannot.

Report concisely: expect path, files touched, any miss — then stop without committing unless asked.
