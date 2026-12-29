---
name: bug-hunter
description: >-
  Find one real reproducible bug in the codebase, write a failing regression
  test, fix the bug, verify all checks pass, and write the PR report. Use when
  the bugHunter lump runs.
disable-model-invocation: true
---

# Bug hunter

Find **one** real bug, prove it with a failing test, fix it cleanly in this run, and write the PR report to the scratch path given in the prompt (it becomes the GitHub PR body and is not committed). One bug per run, then stop.

## What counts

A bug is behavior that contradicts the docs, the requirements of a shipped feature, or an invariant the code itself enforces, and that you can reproduce.

A style nit, a missing feature, an unused export, and a wording tweak belong to other lumps (`polisher`, `trimmer`, `writer`). Leave them alone.

Inspect `packages/core`, `packages/recipes`, `packages/apps/cli`, `packages/apps/cli/cli-utils`, `packages/apps/dashboard`, and the tests beside them. Prioritize recently rewritten 0.12 hot paths (worker lifecycle, locks, queues, branch discovery, group scheduling, followups, `run`/`cancel`/`clean`, and crash/timeout/race edge cases) over minor leaf helpers. Check any `## Pending review` PRs included in the prompt first and avoid touching a bug already pending review.

## Procedure

1. Hunt for one concrete, high-signal bug you can prove.
2. Write or reproduce a failing test first and run it so you observe the failure before fixing the product code.
3. Implement the smallest, cleanest fix that preserves existing contracts and follows `AGENTS.md` and `.agents/memory/`.
4. Re-run the regression test and the affected package tests so you observe the test passing.
5. Write the PR report to the scratch path named in the prompt before finishing (do not commit a report file into the repo).

## PR report format

A reviewer should be able to verify and merge from the PR description alone:

```markdown
# <scope>: <short bug summary, <= 72 chars total as commit subject>

## Bug
What was wrong and where (`file:line`), and which invariant or doc it violated.

## Repro & failing test
How it reproduces and the exact failing test/command observed before the fix.

## Fix & passing test
What changed and the exact test/check results after the fix.
```

Keep it concise and factual (about one screen).

## Bounds

- Fix one bug only; do not bundle unrelated refactors or drive-by edits.
- Do not edit `IDEAS.yaml` or existing `bugfixes` backlog items.
- Leave no committed or stray scratch files behind (only write the report to the gitignored path named in the prompt).
- If you cannot find a real, reproducible bug outside any pending PRs, leave the working tree completely clean (do not edit any files and do not write the PR report) and stop.

## Check

The lump runs `npm run build && npm run check-types && npm run lint` and all workspace unit tests after your prompt. Fix any failure without widening the change.
