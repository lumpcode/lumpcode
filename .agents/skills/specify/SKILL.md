---
name: specify
description: Turn a problem, a fuzzy feature idea, a partial spec, or an existing item into one or more specified work items, each at an agreed depth. Use when the user wants to refine, spec, ticket, or re-check an idea or an item.
---

# Specify

Take my input, from very fuzzy to already written, small or big, to a clear result: which items exist, how deep each one is specified, and in most cases a spec of the main problem that is ready to implement.

This skill is the method only. Where items live and what their files look like comes from the **`spec-format`** skill: load it before grounding, and use its answers wherever this skill says *destination*, *item*, *group*, *dependency*, *depth*, or *run path*.

## 1. Intake

Classify my input and state the route in one line before anything else.

| Input | Route |
| --- | --- |
| A problem, maybe with solution ideas | Ground, explore solutions, grill the chosen one |
| A feature idea with no problem stated | Ask what problem it solves, then as above |
| A defined problem or feature with gaps | Ground, grill the gaps |
| An existing item | Ground, verify, grill what changed |

## 2. Ground

Before asking anything, read the code, the memory, and the existing items that touch the topic (`spec-format` says where). Never ask what the repo answers.

**Verify** (existing item only): compare it to the code, the memory, and the work done since it was written. Report what still holds, what is outdated, and what is now wrong. Propose one outcome: keep, update, split, merge, park, or delete.

## 3. Shape

One topic and one question per message. Pick the mode per topic:

- **Fuzzy** (the problem, or the solution space, is still open): use the `explore` skill. Propose two or three directions, recommend one, discuss.
- **Direction chosen**: use the `grilling` skill. One decision at a time, each with a recommended answer, toward precise interfaces.

Switch freely when a grilled decision reopens the space. Keep a short running list of what is decided and what is still open, and show it when the list changes shape.

## 4. Cut

Agree with me, one decision at a time:

1. **Split**: separate top-level items for independent verticals that can ship to `dev` alone, or an umbrella group with vertical child tickets for one big vertical (or a coherent set that must land together on `feature/<parent>`). Follow `write-tickets` for slicing rules.
2. **Destination** of each item, from the ones `spec-format` lists.
3. **Depth** of each item, from the levels `spec-format` lists. Mixes are normal: a group specified in full whose children are only captured, or one item with a memo and a diagram.
4. **Run path** of each item: which stages it goes through once filed, coherent with its depth. Propose it with a one-line reason; do not assume the full default.

The main problem should end specified unless I choose otherwise. Anything left open must be written down at a depth that allows open questions, never dropped.

## 5. Write

Write only what we agreed. Follow `spec-format` for paths and file shapes, `write-tickets` for groups and dependencies, and `write-requirements` for any fully decided spec. Extra files (memo, diagram, HTML explainer) only when we chose them.

## 6. Close

End with a map: each item, its path, its depth, its run path, what it depends on, what is still open and where that is written. Then name the next step.

## Ground rules

- Start from the naive solution and prefer smaller interface surface for equal or more capability; only add complexity when a concrete blocker or hole forces it.
- Recommend, and keep the recommendation separate from my direction.
- Short exchanges, no walls of text. Expose holes and clarify choices with bulleted schematic traces (2–4 short bullets with logic connectors like *Then* / *So*) on the repo's own entities (`<Entity> X`, `<Entity> Y`, `<Item> A`), not prose or realistic stories.
- Do not write files before step 5, and do not implement anything.
