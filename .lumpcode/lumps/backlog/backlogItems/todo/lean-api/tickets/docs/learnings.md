# Learnings

## Expected

`desc.yml`, `requirements.md`, `expect-test.yml` and `expect.yml` (no `testPlan.md`). For the testImpl stage, `expect-test.yml` asks for tests that are skipped until the impl:

- `packages/apps/website/app/utils/docsLinks.unit.test.ts` (new, about +70): every relative `.md` link between `DOCS/*/*.md` pages resolves to a file, and its `#anchor` to a heading (`slugify` from `renderMarkdown.ts`). Every `lumpcode.com/docs/<section>/<page>[#anchor]` in the non-test `.ts` files of `packages/apps/cli/src`, `packages/core/src` and `packages/recipes/src` resolves the same way.
- `seo/installPromptDryRun.unit.test.ts` (-10 / +1): remove the `postSetupWorkspace*` cases.
- `seo/installPrompt.unit.test.ts` (-3 / +4): the prompt and the skill section show `agent`, `contexts` and `fromPathTemplate`, and no `postSetupWorkspaceFn`, top-level `command` or `contextListJson`.

## Landed

This stage's marker commit does not exist yet. Working tree:

- `packages/apps/website/app/utils/docsLinks.unit.test.ts` (new, 105 lines, `describe.skip` marked `// docs (lean-api): unskip in the impl stage.`). It has three cases:
  - Relative DOCS links: fenced code is skipped; heading ids are built the way `renderMarkdown` builds them, with the `-2` suffix on repeats.
  - `lumpcode.com/docs/...` URLs in source.
  - The canonical sections of goal 3 plus `reference/migrate-0-12.md#the-lean-lump-config` exist.
- `packages/apps/website/seo/installPrompt.unit.test.ts` (+23 / -2):
  - `'postSetupWorkspaceFn'` is removed from the required markers of the prompt and of the skill section.
  - Two new `it.skip` cases (prompt, skill): `agent: { ...TEMPLATE_AGENT, ...config.agent }`, `contexts: fromPathTemplate(` / `fromPathTemplate(`, and none of `postSetupWorkspace`, `contextListJson`, `getContextListFn` (the skill also excludes `contextMatchFn`). A new `lumpBlocks` helper checks that no `export default` ts block has a top-level `  command:`.
- `packages/apps/website/seo/installPromptDryRun.unit.test.ts` (+1 / -11): the `postSetupWorkspace*` fields and assertions are gone. The passthrough case keeps `postTeardownWorkspace*` only. The worktree-preparation case asserts `postTeardownWorkspaceCommand` is unset instead.

Status:

- **With the tests skipped:** `npm run test -w=@lumpcode/website` passes (30 passed, 5 skipped).
- **Before the impl (unskipped):** in the link test, both link cases already pass on today's DOCS and code. The canonical-sections case fails on `author/workflows.md#prepare-once-per-branch` and `reference/migrate-0-12.md#the-lean-lump-config`. The two install-prompt cases fail too: the prompt and the skill still show `postSetupWorkspaceFn` and `contextListJson`.

## Gap

- The link test is 105 lines, not about 70, because of the added canonical-sections case. That case checks the goal 3 table and the new migrate-0-12 heading, which the requirements' link test alone would not catch.
- The removed-field errors print only the bare `…/migrate-0-12` URL (`validateLumpJsConfigFields`, `getJsConfigFromLumpName`), with no per-field anchor. The URL test therefore covers them at page level. Per-field anchors are only checked if the code starts printing them.
- The top-level `command` check is narrower than goal 2's `^\s*command:` grep. It only looks at `export default` blocks with a two-space indent, so that a `TEMPLATE_AGENT = {\n  command: … }` const in the template stays allowed.
