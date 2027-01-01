# Design principles

General design and structural principles for changing the codebase.

- **Naive first, minimal surface**: start from the simplest solution that works; only add abstraction, indirection, flags, or options when a concrete blocker forces it. Compose or unify existing primitives before adding new ones.
- **No parameter-drilling**: when a function can read a value directly from its source of truth using context it already has, resolve it there instead of threading it through intermediate callers or asking users to repeat it. Pass it explicitly only when purity (sync helpers), loops/hot paths, locks, or a pinned snapshot require it.
- **Single canonical owner**: put each cross-cutting concern (config resolution, guards, compat fallbacks, filters) in one module so callers never reimplement or diverge from it.
- **Keep boundaries clean**: avoid speculative wrappers or one-caller abstractions (keep single-caller helpers inline and extract only when real duplication proves the need); delete dead code and superseded paths rather than keeping them around; limit edits to the packages in scope and note cross-package follow-ups separately.
