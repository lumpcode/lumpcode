---
name: write-requirements
description: Write a fully decided requirements spec for the feature discussed in the current conversation. Use when the user asks to write, draft, or generate requirements or a spec for the work being discussed, or when specify reaches a Specified item.
---

# Write requirements

Turn the **full context of the current conversation** into one precise, concise, fully decided spec. Path, headings and metadata come from the **`spec-format`** skill; this skill says what goes in them.

## Before writing

1. **Synthesize the conversation.** Extract the feature, the decisions made, the constraints and the open threads. The spec captures *this* feature, not a template.
2. **Resolve unknowns cheaply.** Read the files and code the conversation names to state real contracts (types, schemas, paths, function names). Do not invent APIs.
3. **Settle placement, not only behavior.** For a cross-cutting concern (compat shim, shared filter, path helper, start gate, list or scan helper), decide which one module owns it. If ownership is fuzzy, ask: staged implementation agents otherwise reimplement the same logic at every call site.
4. **Ask when unclear.** If anything material is still ambiguous, contradictory or missing, ask before writing. The spec reads as fully decided: no open questions in it. Open questions belong in a lower depth (see `spec-format`), not here.
5. **One item or a group?** A spec is for one fully decided item. If the work splits into several demonstrable milestones, separate ownership decisions, or a wide refactor, use `write-tickets` and write the group's general spec plus a spec only for the children that need one.

## Core principles

- **Contracts, not code.** Specify decisions as contracts: signatures, Zod or JSON schemas, config and data shapes, file paths, CLI syntax, exit codes and JSON envelopes. Tables and minimal signature sketches; no function bodies.
- **Ownership.** Name the canonical owner of each shared concern (one util or one command boundary) and state that callers must not reimplement it. Prefer "compat only in `resolveX` / `listY`" to "at the resolve layer".
- **Pin product shape, leave harmless implementation free.** Pin operator-visible behavior, failure codes, path layouts and public signatures. Do not over-constrain incidental types or algorithms that agents will follow literally: "keyed by `lumpName`", not `ReadonlyMap` vs `Record`; "full-string `*` only", not `RegExp` vs a manual matcher.
- **Name new utils when reuse is intended**, with a one-line contract, so later stages do not invent a parallel helper.

## Section guidance

- **Proposed behavior and UX**: where the contracts live. Signatures like `acquireLock({ path, mode }) → Success<ReleaseFn> | Failure<string>`, config shapes, CLI usage, message and envelope examples. Sketch only the fields that matter.
- **Technical approach**: ordered steps mapped to files. *What* each step changes (contract, path, behavior), not *how*. For each new or rewritten shared helper, state owner and non-owners.
- **Testing strategy**: which test proves which part, at which level (unit, integration, E2E). Flag existing tests that must change and why. No assertions or setup code.
- **Acceptance criteria**: each tied to a goal and checkable without reading source. When placement matters, add one anti-duplication check ("no second legacy path fallback outside the named owner").

## Signature sketch discipline

Implementation agents treat typed sketches as mandatory.

| Do | Don't |
| --- | --- |
| Required fields, success and failure shapes, reserved ids, path templates | Prescribe `Map` vs `Record` or `Set` vs array unless load-bearing |
| "Pattern language: only `*` (full-string); no `?` / `**` / `/`" | Mandate regex vs manual matcher |
| "Compat read for legacy paths owned by X" | "Companions may fall back" with no single owner |
| Preferred util name when introducing one | "New kit under `utils/`" with no name |

If a sketch is illustrative only, say so in one clause, or leave it out.

## After writing

- The file sits where `spec-format` says, with its headings in order.
- Re-read for concision: one canonical spot per idea, no duplicated prose.
- No code snippets slipped in, and every shared concern has a named owner.
