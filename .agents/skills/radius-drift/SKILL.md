---
name: radius-drift
description: >-
  Measures how far a branch or PR drifted from an expect.yml: files, sizes, and
  listed symbols. Explains the gaps. Use when the user asks to check drift,
  compare against expect.yml, or run /radius-drift. Helps the reviewer focus
  on the changes that look most unexpected.
disable-model-invocation: true
---

# Drift

Compare the current branch/PR against `expect.yml` (schema in `/radius-expect`; legacy `blast.yml` root paths + `change` are still supported without symbols). Focus strictly on contract drift, not general code review.

## Resolve the expect

1. Use the user's path, else score all `*expect.yml` / `*blast.yml` files by branch/PR name overlap and changed file overlap (`git branch --show-current`, `gh pr view`). Ask if ambiguous.
2. Read the chosen expect in full before judging.

## Measure the PR

Run the checker from this skill directory (pass `--base <ref>` if needed, `--json` for structured output):

```bash
node scripts/check-expect.mjs --expect <path-to-expect.yml>
```

Diff against PR base (else `origin/main` / `main`; note if the tree is dirty):

```bash
git diff --name-only <base>...HEAD
git diff --numstat <base>...HEAD
```

Read actual diffs for listed and material extra files to judge **intent** and check listed symbols (`create`: symbol added; `update`: hunk touches symbol; `delete`: symbol/file removed). Ignore `expect.yml` / `blast.yml` itself as an extra.

## Judge fit

| Signal | Flag when |
| --- | --- |
| **Missing** | Expect path has no diff (and `desc` is not a no-op) |
| **Extra** | Unlisted file changed (especially large/unrelated; supporting tests/barrels are notes, not failures) |
| **Over / under** | Actual `-/+` is ≥ 2× and ≥ 20 lines off (tighter on `src/` than tests) |
| **Intent** | Diff does not match `desc` |
| **Symbol** | Listed `create` / `update` / `delete` did not happen (unlisted symbols are not findings) |

## Output (chat only)

Do not post GitHub review comments unless asked.

**Expect** — path chosen, why, and top-level `desc`.

**Fit** — table with columns `File | Expect −/+ | Actual −/+ | Symbols | Change` (one row per expect path + extras).

**Findings** — grouped by signal (skip empty groups): file, expected, actual.

**Verdict** — `matches` / `close` / `drifted` + one sentence (`matches`: listed files present, intent/symbols match, sizes close; `close`: small extras or modest size misses; `drifted`: missing work, large unlisted surface, intent mismatch, or missed symbol).
