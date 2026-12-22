# Agent skills and tickets

- **Specifying work**: `specify` is the entry skill. Method (`specify`, `explore`, `grilling`, `write-tickets`, `write-requirements`, `ideas-to-backlog`, `triage-one-by-one`, `auto-triage`) is separate from repo storage (`spec-format`); update `spec-format` alone when backlog layout changes. Specs are contracts without code or "Open questions" (put open questions in `memo.md`).
- **`expect.yml`** (beside `desc.yml`): pre-impl scope contract (`desc`, `files`, `"-"` / `"+"`, `symbols` `create | update | delete`; legacy `blast.yml` / `change` still reviewed, new writes use `files`). Managed by `radius-expect`, `radius-impl`, and `radius-drift`.
- **Project skills (`.agents/skills/<name>/SKILL.md`)**:
  - Author user-facing (omit internal repo/AGENTS.md framing; link self-contained docs to `https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/...`).
  - Commit under `.agents/skills/` (never `.cursor/skills/` or `~/.cursor/skills-cursor/`).
  - Direct users to `lumpcode lump-plan` instead of bundling custom validator scripts.
  - Only skills in `PUBLIC_SKILLS` (`scripts/public-skills.mjs`, currently `lumpcode`) publish via `npm run publish-skills` (`npx skills add lumpcode/skills`); internal skills (`radius-*`, `watch-feature-prs`, `be-honest`, …) stay repo-local.
