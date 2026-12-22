---
name: auto-triage
description: >-
  Choose 1 to 5 work items from raw ideas and existing items, and file each
  one fully specified, set to go straight to implementation. Use when the
  autoTriage lump runs. Decides without asking the operator.
disable-model-invocation: true
---

# Auto triage

Turn waiting ideas and idle items into work the other lumps can implement on `dev`. You decide. You do not ask the operator.

Where ideas and items live, the destinations, file shapes and how to promote, park or delete come from the **`spec-format`** skill. Load it first.

## Sources

1. The ideas inbox. Leave parked ideas alone.
2. The open items of every destination.

Read both before you choose. Skip a candidate that duplicates an open item.

An item held for a human spec (see `spec-format`) is off limits: do not edit it, do not add a spec, do not split or replace it. The run's validation fails if one of these folders changed.

## What one run produces

1 to 5 items in total, across destinations. Prefer several small, interesting updates a reviewer can merge one at a time. When the best candidate is one large idea or one oversized item, split that one candidate into 2 to 5 small items instead of promoting it whole.

Each item:

- Leaves the tree buildable and the product coherent on its own, so it can merge to `dev` without waiting for a later item to compile.
- Is a top-level item, never part of a group: group children do not run on the `dev` scan.
- Depends only on items in the same destination, and only when it needs that item's code already on `dev`.
- Is at the **Specified** depth, set to go straight to implementation with no test stage.
- Copies the idea's priority when set. Otherwise use 20 or higher so priority 0 items stay ahead. Later items of a split get the previous one's priority plus 1.

The spec follows `write-requirements`: start from the naive design with the smallest interface surface that covers the need, bullet-oriented and concise with contracts (not code), problem-before-part framing, inline schematic traces where helpful, and a named owner for any shared concern. It is the plan the implementing lump will follow.

## Caps

After this run, no destination has more than 5 open items. If one is already at 5, add nothing there. You may still write the spec of an item there that has none, unless it is held for a human spec.

## Ideas

Promote, split or park ideas as `spec-format` describes. A split removes only the idea it came from. Park an idea with a one-sentence reason when it cannot be specified from the code, instead of inventing an item.

## Idle items

You may replace one item that has no spec and no test plan when its task is too big for one PR: delete it and add the split items in the same change. Leave any item that already has a spec.

## Bounds

Product code, tests, docs pages and website copy stay untouched. This run only edits the ideas inbox and the open items.

When every candidate is parked, duplicated, or would push a destination past 5 items, write `.lumpcode/lumps/autoTriage/skipped.md` with the reason in a few sentences and stop.
