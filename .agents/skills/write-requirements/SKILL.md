---
name: write-requirements
description: Write a fully decided requirements spec for the feature discussed in the current conversation. Use when the user asks to write, draft, or generate requirements or a spec for the work being discussed, or when specify reaches a Specified item.
---

# Write requirements

Turn the **full context of the current conversation** into one precise, concise, fully decided spec. Path, headings and metadata come from the **`spec-format`** skill; this skill says what goes in them.

## Before writing

1. **Synthesize the conversation.** Extract the feature, the decisions made, the constraints and the open threads. The spec captures *this* feature, not a template.
2. **Resolve unknowns cheaply.** Read the files and code the conversation names to state real contracts (types, schemas, paths, function names). Do not invent APIs.
3. **Check simplicity and surface.** Verify whether the naive approach works without holes and whether any proposed flags, config fields, or concepts can collapse into existing primitives. For every added concept or knob, know the concrete blocker that forced it.
4. **Settle placement, not only behavior.** For a cross-cutting concern (compat shim, shared filter, path helper, start gate, list or scan helper), decide which one module owns it. If ownership is fuzzy, ask: staged implementation agents otherwise reimplement the same logic at every call site.
5. **Ask when unclear.** If anything material is still ambiguous, contradictory or missing, ask before writing. The spec reads as fully decided: no open questions in it. Open questions belong in a lower depth (see `spec-format`), not here.
6. **One item or a group?** A spec is for one fully decided item. If the work splits into several demonstrable milestones, separate ownership decisions, or a wide refactor, use `write-tickets` and write the group's general spec plus a spec only for the children that need one.

## Core principles

- **Bullet-oriented, snappy, problem-before-part.** Use short bullets for intent and behavior, and types/schemas/signatures for contracts; avoid narrative paragraphs. Open each major spec part with 1–2 crisp lines stating the problem it solves, then give the contract. State every fact once: never echo it across sections.
- **Naive-first, minimal surface.** Prefer less interface surface that delivers the same or more capability. When the design moves past the naive way or introduces a new concept/option, state in one line the concrete blocker that forced it.
- **Contracts, not code.** Specify decisions as contracts: signatures, Zod or JSON schemas, config and data shapes, file paths, CLI syntax, exit codes and JSON envelopes. Tables and minimal signature sketches; no function bodies.
- **Bulleted schematic traces when needed.** When ordering, concurrency, or an edge case is not obvious from the types and bullets, add a 2–4 bullet trace inline right beside that part — one step per bullet, using logic connectors (*Then*, *So*, *If*) and short placeholder names on the repo's own entities and ontology (`<Entity> X`, `<Entity> Y`, `<Item> A`). Never write narrative persona stories or dense semicolon one-liners.
- **Ownership.** Name the canonical owner of each shared concern (one util or one command boundary) and state that callers must not reimplement it. Prefer "compat only in `resolveX` / `listY`" to "at the resolve layer".
- **Resolve at the choke point, not through pass-through chains.** When a cross-cutting config or state value is needed deep in a call graph, check whether the leaf owner (or single choke point) already receives enough context to resolve it (e.g. `projectRoot`, an existing config or result object) before threading a new parameter through intermediate callers that never use it.
- **Pin product shape, leave harmless implementation free.** Pin operator-visible behavior, failure codes, path layouts and public signatures. Do not over-constrain incidental types, algorithms, or internal helper file splits that agents will follow literally: "keyed by `id`", not `ReadonlyMap` vs `Record`; "full-string `*` only", not `RegExp` vs a manual matcher.
- **Name new utils when reuse is intended**, with a one-line contract, so later stages do not invent a parallel helper.

## Section guidance

- **Proposed behavior and UX**: where the contracts live. Open each sub-part with 1–2 lines on the problem it solves, then bullets + signatures (`acquireLock({ path, mode }) → Success<ReleaseFn> | Failure<string>`), config shapes, CLI usage, and message/envelope examples. Sketch only the fields that matter. When adding public surface, keep the net-new surface immediately visible (flags, keys, exports, concepts).
- **Technical approach**: ordered steps mapped to files, only when needed to pin ownership or touchpoints. *What* each step changes (contract, path, behavior), not *how*, and without inventing speculative helper files when one module suffices. For each new or rewritten shared helper, state owner and non-owners.
- **Testing strategy**: which test proves which part, at which level (unit, integration, E2E). Flag existing tests that must change and why. No assertions or setup code.
- **Acceptance criteria**: each tied to a goal and checkable without reading source, without restating earlier bullets verbatim. When placement matters, add one anti-duplication check ("no second legacy path fallback outside the named owner").

## Signature sketch and prose discipline

Implementation agents treat typed sketches as mandatory, and long prose hides real contracts.

| Do | Don't |
| --- | --- |
| Required fields, success and failure shapes, reserved ids, path templates | Prescribe `Map` vs `Record` or `Set` vs array unless load-bearing |
| "Pattern language: only `*` (full-string); no `?` / `**` / `/`" | Mandate regex vs manual matcher |
| "Compat read for legacy paths owned by X" | "Companions may fall back" with no single owner |
| Preferred util name when introducing one | "New kit under `utils/`" with no name |
| Short bullets + types; open each part with 1–2 lines on the problem it solves | Narrative paragraphs or repeating the same points in Goals, Behavior, and Acceptance criteria |
| 2–4 bullet trace on repo entities with logic connectors (`- Job A and Job B run together` / `- Then Job A deletes X` / `- So Job B cannot call X`) | Dense semicolon one-liners, `"As a user running concurrent jobs, I want..."`, or abstract `"Runs must stay isolated"` |
| Minimal surface; 1-line "why not naive" when adding a concept or option | Speculative config knobs, wrapper layers, or extra helper files for hypothetical future cases |

If a sketch is illustrative only, say so in one clause, or leave it out.

## After writing

- The file sits where `spec-format` says, with its headings in order.
- Re-read for concision and surface: one canonical spot per idea, no repeated prose across sections, minimal net-new surface.
- No code snippets slipped in, and every shared concern has a named owner.
