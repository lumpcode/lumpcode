---
name: write-tickets
description: Break a plan, a spec, or the current conversation into tracer-bullet work items with blocking edges, and write them as a group. Use when the work is too big for one item, or when specify decides to split.
---

# Write tickets

Break a plan, spec or conversation into **tickets**: vertical slices that each fit one item, each declaring the tickets that **block** it. Where items live and how they are written comes from the **`spec-format`** skill: destination, group layout, dependency syntax, depths.

## 1. Gather context

Work from the conversation. If I pass a reference (a spec path, an existing item, an issue, a URL), read all of it. If the destination is ambiguous, ask once.

## 2. Explore the codebase

If not done yet, read the code the work touches. Use the project's vocabulary in titles and tasks. Look for prefactors: make the change easy, then make the easy change.

## 3. Draft vertical slices

<vertical-slice-rules>

- Each slice cuts a narrow but complete path through every layer (schema, API, UI, tests): vertical, not one horizontal layer.
- A completed slice is demoable or verifiable on its own.
- Each slice fits in one fresh context window.
- Prefactoring comes first.

</vertical-slice-rules>

**Umbrella vs top-level items.** Use an umbrella for one big vertical or a coherent set of verticals that must land together on `feature/<parent>` before reaching `dev`; cut each child ticket as vertically as possible. When features are independent verticals that can ship to `dev` on their own, make them separate top-level items instead of an umbrella.

Give each ticket its **blocking edges**: the tickets that must finish before it starts. A ticket with no blockers can start at once.

**Wide refactors are the exception.** Always split by vertical capability first. Only fall back to **expand–contract** when a single indivisible vertical is still a mechanical change (rename a column, retype a shared symbol, thread a config value across dozens of callers) whose blast radius does not fit one slice: expand (add the new form beside the old), migrate call sites in batches sized by blast radius (per package, per directory), each blocked by the expand and green on its own, then contract (delete the old form) blocked by every batch. When even batches cannot stay green alone, let them share an integration branch that blocks a final integrate-and-verify ticket.

## 4. Quiz me

Present the breakdown as a numbered list. For each ticket: **title**, **blocked by**, **what it delivers** end to end, **depth** (one of the `spec-format` depths; a spec when the ticket has a public surface, non-trivial failure modes, a cross-cutting owner, or more than one reasonable approach), and **run path** (its stages, coherent with the depth; test stages only where they pay off).

Ask whether the granularity is right, whether each blocking edge truly gates, whether each run path is right, and what to merge or split. Iterate until I approve.

## 5. Write

- One item per ticket, in the group layout `spec-format` gives, with priorities ordered so the frontier is clear.
- The group's general spec: the problem, global goals and non-goals, key decisions and shared interfaces with their owners, a ticket map, and acceptance criteria for the whole group. It does not repeat ticket specs.
- For each ticket at the Specified depth, use `write-requirements`.
- Do not modify unrelated items or existing specs.

## After writing

- Every item name matches its folder; every dependency points at a real item.
- Each `task` stays one to three sentences, an outcome, not a layer-by-layer list.
