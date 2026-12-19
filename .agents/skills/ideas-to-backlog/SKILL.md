---
name: ideas-to-backlog
description: >-
  Batch-triage raw ideas into backlog items (promote, reject, park, or spawn
  ideas) in an interactive session. Use when running the ideasToBacklog
  lump cloud agent, or when the user asks to triage ideas into the backlog.
---

# Ideas to backlog

Help me choose which ideas to act on today, clarify them lightly, then apply the file updates when I say we are done for today.

Where ideas live, the destinations, the item shape and what promote, reject, park and spawn change on disk all come from the **`spec-format`** skill. Load it first.

The dedicated worker does not run this skill. The `autoTriage` lump (`.agents/skills/auto-triage/SKILL.md`) promotes ideas on its own. Use this skill when a person is in the session and will say when the batch is done.

## How to run it

1. Read the ideas inbox and summarize unparked vs parked counts in one or two sentences. When listing candidates, show any set priority.
2. Propose a batch: higher priority first, then related ideas, or the first few if nothing stands out. Ask me to confirm or adjust.
3. For each idea, pick one destination (ask if unclear) and clarify with **"Is this what you meant?"** → Yes / No / Explain more precisely. Prefer verification over A/B/C menus.
4. Only on a real blocker: present it, offer a very global A/B/C, and give a recommendation.
5. Do **not** grill for full interfaces. Promote at the Captured depth by default; pin one or two load-bearing contracts only when they make the item useful. An idea that needs real specifying goes through `specify` instead.
6. When I say we are **done for today**, apply every outcome at once and stop. Untouched ideas stay as they are.

## Outcomes

Each idea ends as **promote**, **reject**, **park**, or stays untouched; new ideas met on the way are **spawned**. Apply them as `spec-format` describes. One session may mix outcomes and write to several destinations. Do not leave half-applied edits. Commit the settled inbox and items on this branch.

## Unpark

To refine a parked idea again later: clear its park reason **and** delete the open `ideasToBacklog` lump branch if one is still open.

## Ground rules

- Ask one focused question at a time.
- Explore the codebase when a question can be answered that way.
- Do not implement product features in this session, only triage ideas into items.
