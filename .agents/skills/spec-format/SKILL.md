---
name: spec-format
description: How this repo stores and writes work items (IDEAS.yaml, backlog lumps, desc.yml, tickets, requirements.md, depth levels, parking). Loaded by specify, write-tickets, write-requirements, ideas-to-backlog, triage-one-by-one and auto-triage; use it directly when filing or editing a backlog item.
---

# Spec format (this repo)

The method skills (`specify`, `write-tickets`, `write-requirements`, `ideas-to-backlog`, `triage-one-by-one`, `auto-triage`) speak of *ideas*, *destinations*, *items*, *groups*, *dependencies*, *depths* and *parking*. This file maps those words to this repo. When the backlog layout changes, change this file only.

## Destinations

An item goes into one lump, then into `todo/` (scheduled) or `keep/` (kept, not scheduled: never runs, `dependsOn` not checked).

| Lump | For | Recipe |
| --- | --- | --- |
| `backlog` | Features: product behavior in core, CLI or recipes | `featureBacklog` |
| `qol` | Small quality-of-life changes in the product | `featureBacklog` |
| `bugfixes` | Known defects, with a repro in the spec | `featureBacklog` |
| `docs` | Operator docs, naming, website copy | `backlog`: `name`, `task`, `priority`, `dependsOn` only; reads `requirements.md` when present |

Path: `.lumpcode/lumps/<lump>/backlogItems/<todo|keep>/<name>/`.

## Ideas inbox

Raw ideas, not yet items, live in `IDEAS.yaml` at the repo root: a list of `{ name, task, blocked?, priority? }` (ignore unknown keys). `name` is unique, may be ephemeral (`1`, `A`). `priority`: lower is more important. A non-empty `blocked` string means parked.

- **Promote**: remove the entry, create the item in a lump. Carry `priority` over (same meaning, per lump); the item `name` may differ (kebab-case).
- **Reject**: remove the entry.
- **Park**: keep the entry, set `blocked` to a short reason (keep `priority`).
- **Spawn**: append `{ name, task }`, optional `priority`.

## Park, delete, merge an item

- **Park**: move the folder from `todo/` to `keep/`. To schedule it again, move it back and fix its `dependsOn`.
- **Hold for a human spec** (stays scheduled): `stages` containing `manualReq` and no `requirements.md`. Auto-triage leaves such an item untouched.
- **Delete**: remove the folder. **Merge**: fold the task and files into the target item, then delete the folder. In both cases fix every `dependsOn` that named it.

## Where existing work lives (grounding, verifying)

- Items: `backlogItems/todo/`, `keep/`, `completed/` of every lump above. Order of work: `priority` and `dependsOn` in `backlog/backlogItems/todo/`.
- Conventions and product rules: `.agents/memory/` (`AGENTS.md` index first).
- Work done since an item was written: `git log` on the touched packages, and `completed/` items with a later `completedAt`.

## Item, group, dependency

- **Item**: a folder whose `desc.yml` is the only required file.
- **Group**: an umbrella item with children at `todo/<parent>/tickets/<ticket>/`. The umbrella never runs item stages; it completes when every ticket is done. Its general spec lives in the umbrella folder. Tickets run only on the `feature/<parent>` branch, never on the `dev` scan: an item that must run on `dev` is a top-level folder.
- **Dependency**: `dependsOn` lists item names. Same lump: bare name (sibling tickets: bare ticket name; child tickets automatically inherit their umbrella parent's `dependsOn`, so ticket `dependsOn` only needs sibling ticket names). Other lump: `<lump>/<contextName>`, where a ticket's context name is `<parent>-<ticket>`. Never invent a cross-lump ref.
- **Name**: kebab-case, equals the folder name, stable, must not end in `_req`, `_testPlan` or `_testImpl`. Ticket names must stay unique within their umbrella.

```yaml
# yaml-language-server: $schema=https://lumpcode.com/schemas/featureBacklogDesc.schema.json
name: <kebab-name>
task: >-
  One to three sentences: what this item makes work, from the user's or
  operator's side. Point at the extra files when there are some.
priority: 10        # lower runs sooner, per lump
stages: [manualReq, testImpl, impl]   # featureBacklog only; tickets inherit when omitted
dependsOn:          # omit when nothing blocks
  - <item-name>
manual: false       # true skips the item (not inherited)
```

`docs` items use `backlogDesc.schema.json` and no `stages` or `manual`.

## Depths

| Depth | Files | Typical `stages` |
| --- | --- | --- |
| **Captured** | `desc.yml` | Omit (waits for a human `requirements.md`), `[req, testImpl, impl]` when an agent may write the spec, `[directImpl]` when the task is self-evident |
| **Noted** | + `memo.md` (decided and open, open questions allowed, dated) | Omit: the `manualReq` gate keeps it from running |
| **Specified** | + `requirements.md` (fully decided, no open questions) | Omit, or `[testImpl, impl]`: the gate passes because the file exists. `[impl]` goes straight to implementation, no test stage |
| **Explained** | + any agreed extra: `pattern.md`, `types.md`, `*.excalidraw`, `*.html` | As for the depth beside it |

## Run path (`stages`)

`stages` is how an item will run. It is chosen per item, not left to the default `[manualReq, testImpl, impl]`.

| Stage | Does |
| --- | --- |
| `req` | An agent writes `requirements.md` |
| `manualReq` | Gate, no agent: waits for a human `requirements.md` (wins over `req`) |
| `testPlan` | An agent writes `testPlan.md` |
| `testImpl` | An agent writes the tests first, skipped (`it.skip`), for review |
| `impl` | An agent implements; waits for `requirements.md` unless `req` is listed |
| `directImpl` | An agent implements without `requirements.md` (wins over `impl`) |

- **Keep it coherent with the depth**: no `req` when the spec is written; `manualReq` only while a human still has to write it; `directImpl` only when the task needs no spec.
- **Test stages are optional**: `testImpl` (and `testPlan` for a wide test effort) only when tests first pay off: a public contract, precise failure modes, a risky change. Docs, renames, small fixes and config usually run `[impl]` or `[directImpl]`. Removal tickets should omit `testImpl` (use `[manualReq, impl]` or `[impl]`), because removing a feature deletes or adapts existing tests in the same commit as the code removal rather than adding new skipped tests.
- **Groups**: a ticket with no `stages` inherits its umbrella's. Set `stages` on the ticket when it differs.
- **Confirm with the user**: propose each item's `stages` with one line of reason, and write them only once the user agrees.

Never write the deprecated `workflow` field or a boolean `manualReq`.

## requirements.md shape

Keep this order and these headings; drop the ones that do not apply. Write bullet-oriented, snappy specs: state each fact once (do not echo `Goals` across `Proposed behavior` and `Acceptance criteria`), open each new spec part with 1–2 lines on the problem it solves, and place brief schematic traces inline where they clarify behavior instead of a separate user-stories section.

```markdown
# Requirements: <title>

| Field | Value |
| --- | --- |
| **Backlog** | `<lump>` · priority **<n>** · type **<feature|fix|...>** |
| **Status** | <Pending implementation | ...> |
| **Depends on** | <refs or —> |
| **Packages** | <packages touched; which is primary, which stay unchanged> |

## Problem statement and motivation
## Goals
## Non-goals
## Proposed behavior and UX
## Technical approach
## Testing strategy
## Docs updates
## Acceptance criteria
```

Optional trailing `## Reference:` sections (tables, mermaid) when they clarify. No "Open questions" section.

A group's general `requirements.md` (in the umbrella folder) keeps the problem, global goals and non-goals, key decisions and shared interfaces, and a ticket map, then acceptance criteria for the whole group:

```markdown
## Tickets

| Order | Ticket | Delivers | Depth |
| --- | --- | --- | --- |
| 1 | `add-rate-limit` | Core helper and tests | Specified |
| 2 | `wire-rate-limit` | Helper on every public endpoint | Captured |
```

## Style

Match sibling files in the same lump. Periods and commas over em dashes. Relative links to real files. Commit the items on the current branch when the session ends.

Schematic traces in this repo use bullet steps with logic connectors (*Then*, *So*, *If*) and entities from `.agents/memory/ontology/`:

- Lump A and Lump B run together on `dev`
- Then Lump A pushes `context X`
- So Lump B's push of `context Y` fails unless it fetches first
