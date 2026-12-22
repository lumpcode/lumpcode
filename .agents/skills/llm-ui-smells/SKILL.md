---
name: llm-ui-smells
description: >-
  Find LLM Smells in the UI and try to fix them. Use the skill for design or refactor of UI.
---

# LLM UI Smells & How to Avoid Them

Every visual flourish, layout block, or label must **orient the user, communicate state, or reduce cognitive friction**. If a design choice exists only to look flashy or repeat prompt context, delete it.

## The 8 UI smells

1. **Monospace eyebrows & tactical furniture** (`01 // OVERVIEW - ACTIVE | 37 UNITS`): delete decorative metadata headers when the section title already communicates the section.
2. **Context leakage in copy**: never expose internal stack, prompt parameters, or backend queue state to users (*"Processed locally in WASM"*, *"Built with Hugo"*, *"Real services, no mocks"*, raw DB field names). Audit every string from the user's point of view.
3. **Pulsing badges & fake telemetry**: never put `ACTIVE` / `VERIFIED` / `LIVE` pills or pulsing dots on normal/static states. Reserve badges for exceptional or active state transitions (`DISCONNECTED`, `ERROR`, `SYNCING`).
4. **Generic purple / aurora monoculture**: avoid unprovoked `#6366f1`/`#8b5cf6` buttons, 135° gradients, and blurry background blobs. Use high-contrast neutrals + one deliberate accent color and flat surfaces.
5. **"Fingernail" cards & card inception**: do not nest bordered cards inside rigid grids or slap protruding pill tabs on top edges. Separate hierarchy with spacing, typography, and divider rules.
6. **Emoji & icon over-decoration**: ban emojis (`🚀`, `✨`, `💡`) in UI controls and headings. Use a single-weight icon set only where an icon adds clarity.
7. **Performative marketing copy**: replace *Elevate, Supercharge, Unleash, Streamline, Empower* and redundant hints (*"[Add a reference] Add a reference..."*) with plain, literal nouns and verbs (*"Assign bugs, track progress, and ship updates."*).
8. **Second-order "tasteful AI" clichés**: avoid over-correcting into generic cream `#FBF9F5` + Fraunces serif + JetBrains Mono + terracotta + `//` tech headings. Match visual language to the domain.

## Quick audit checklist

| Check | Pass condition | Red flag |
| --- | --- | --- |
| **Motivation** | Every animation, gradient, and border communicates state or hierarchy | "Looked too plain without it" |
| **Eyebrows** | Monospace tags used only for real terminal output or serial IDs | `01 // OVERVIEW - ACTIVE` above H2 |
| **Telemetry** | Badges appear only for non-default, critical, or in-flight states | Static `Verified` / `Live` pills |
| **Leakage** | Copy speaks about the user's task, not stack or prompt details | Tech stack or internal queue names |
| **Copy voice** | Plain, functional nouns and verbs | *Elevate, Supercharge, Seamless* |
| **Containers** | Whitespace and typography create hierarchy | Rigid grids of rounded bordered cards |
| **Iconography** | Monochrome icons with functional meaning | Emojis in buttons or headings |
