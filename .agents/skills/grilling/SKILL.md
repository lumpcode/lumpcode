---
name: grilling
description: Grill the user relentlessly about a plan or design until interfaces are precise. Use when the user wants to stress-test a plan before building, or uses any 'grill' trigger phrases.
---

# Grilling

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one-by-one. For each question, provide your recommended answer.

Ask the questions one at a time, waiting for feedback on each question before continuing. Asking multiple questions at once is bewildering.

If a question can be answered by exploring the codebase, explore the codebase instead.

Do not enact the plan until I confirm we have reached a shared understanding.

## Minimal, precise interfaces

Start from the naive design: only move past it when a concrete blocker or hole forces it. Before locking a new flag, config key, parameter, or type, test whether deleting it or folding it into an existing primitive enables the same (or more) capability with less surface.

When possible, drive toward the most precise interfaces during grilling and in the final shared understanding. Prefer concrete artifacts over prose:

- TypeScript types and function signatures
- Zod schemas
- JSON schemas
- GraphQL schemas
- Other formal contracts when they fit the surface (OpenAPI, protobuf, etc.)

Use these to pin down inputs, outputs, invariants, and boundaries. If a decision affects a contract, sketch or refine the relevant artifact in the question or recommendation — not only after agreement.

When a decision, tradeoff, or design hole is not obvious from the signature alone, ground the question in a **bulleted schematic trace** (2–4 short bullets, one step per bullet, with logic connectors like *Then*, *So*, *If*) using short placeholder names on the repo's own entities and ontology (`<Entity> X`, `<Entity> Y`, `<Item> A`):

- Job A and Job B run together
- Then Job A deletes item X
- So Job B fails when it tries to call X

When summarizing the final shared understanding, include the agreed interfaces (or deltas from existing ones) alongside behavioral decisions.
