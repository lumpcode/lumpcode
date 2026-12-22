---
name: explore
description: Explore a fuzzy problem or idea through concrete propositions and discussion until a direction is chosen. Use when the user has a rough idea or an open problem and wants to widen it before deciding, or when specify meets a fuzzy topic.
---

# Explore

Help me turn a fuzzy problem or idea into a chosen direction. It is fuzzy on purpose: widen first, then narrow. Do not rush to a plan.

## How to run it

1. **Reflect** the idea in one or two sentences: the problem, what is clear, what is fuzzy. If I gave a solution without a problem, ask for the problem first.
2. **Ground** in the code, the memory and related existing work, so propositions are built from what exists.
3. **Propose** two or three distinct directions, starting with **the naive direction**: if nothing blocks it and it has no holes, recommend it. Compare directions by **interface surface added vs. capability unlocked**, and check whether unifying existing concepts or removing a special case beats adding a new primitive. For each direction, show its shape (a small table, a sketch, or a short example), what it reuses, what it costs, and the concrete blocker or hole if it breaks. Include one I probably have not considered. Say which one you recommend and why.
4. **Discuss**: react to my pushback, combine directions, and expose holes or compare tradeoffs with **bulleted schematic traces** (2–4 short bullets, one step per bullet, using logic connectors like *Then*, *So*, *If*) on the repo's own entities and ontology (`<Entity> X`, `<Entity> Y`, `<Item> A` — e.g. `Job X` / `Job Y`, `User A` / `User B`). One focused question per message.
5. **Narrow**: restate the sharper version, the tradeoffs, and what is decided vs. still open. Repeat 3–5 on the open parts.
6. **Stop** when a direction is chosen and its remaining questions are decisions, not open space. Summarize it in a few lines. That is where grilling takes over.

## Ground rules

- Propositions, not questionnaires: show a candidate answer and let me react.
- Keep your recommendation separable from my direction.
- Short exchanges, crisp schematic examples on the repo's own entities, no walls of text or realistic persona stories.
- No code and no final plan until I say the direction is chosen.
