---
name: bug-hunter
description: >-
  Review the codebase, run tests, and file 1 to 5 bugs as bugfixes backlog
  items. Use when the bugHunter lump runs. Does not fix the bugs.
disable-model-invocation: true
---

# Bug hunter

Find real bugs and file them. The `bugfixes` lump implements them after this pull request merges. You do not fix the product in this run.

## What counts

A bug is behavior that contradicts the docs, the requirements of a shipped feature, or an invariant the code itself enforces, and that you can show.

Show it with a failing test you ran, or with a short repro (command, input, actual, expected). A style nit, a missing feature, an unused export, and a wording tweak are other lumps' work. Leave them.

Look through `packages/core`, `packages/recipes`, `packages/apps/cli`, and the tests next to them. Run the test script of the package you are inspecting (`npm run test -w=<package>`). A red test is a lead only when the failure is a product bug. A broken test harness is a bug if the harness is wrong; a failing assertion that matches the docs is a broken test, which you may file.

## What one run writes

1 to 5 items, under `.lumpcode/lumps/bugfixes/backlogItems/todo/<name>/`.

Stop at fewer when you cannot show another bug. The lane stays at or below 5 todo folders that contain `desc.yml`, counting folders that already exist.

Each item:

```yaml
# yaml-language-server: $schema=https://lumpcode.com/schemas/featureBacklogDesc.schema.json
name: kebab-name
stages:
  - impl
task: >-
  One sentence: what is wrong and where.
priority: 20
```

`name`, folder rules, reserved suffixes (`_req`, `_testPlan`, `_testImpl`), and `requirements.md` structure follow `.agents/skills/spec-format/SKILL.md` and `.agents/skills/write-requirements/SKILL.md`. Include repro, expected vs actual behavior, and owning module (no patches). Priority ≥ 20 (or `5` if it blocks the worker from running). Top-level `stages: [impl]` items only (no `tickets/`), and do not reuse completed/open `bugfixes` names.

## Bounds

Do not edit product source, tests, docs, or `IDEAS.yaml`. Do not delete an existing bugfixes todo. Test output and scratch files stay untracked.

When you cannot show a single bug, write `.lumpcode/lumps/bugHunter/skipped.md` with the commands you ran and what you looked at, and stop.
