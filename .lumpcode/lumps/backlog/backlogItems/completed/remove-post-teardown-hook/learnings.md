# Learnings

## Expected

From `desc.yml` (stages `[impl]`, depends on `followup`) and `requirements.md`; there is no `testPlan.md` or `expect.yml`:
- `.lumpcode/templates/main.ts` `defineLump` opens the PR with `openPr` instead of `openPrPostTeardown`, keeping `<V, RV, CV, C, P, FR>` inference.
- `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` leave `LumpJsConfig` and `MODULE_PATH_FIELDS`, and both join `REMOVED_IN_0_12` with the replacement `use finish() in config.ts (or followup() for long-lived listeners)`.
- Delete `openPrPostTeardown`, `PostSetupWorkspaceFnInput`, `PostTeardownWorkspaceFn`, `composeLumpWorkspaceFns`, `resolvePostWorkspaceHook` and `skipPostWorkspaceHooks`. `OPEN_PR_PROVIDERS` / `OpenPrProvider` move to `src/kit/openPr/`. `@lumpcode/core` stays unchanged.
- Update the docs, the migration guide, `.agents/memory/` and root `AGENTS.md`. Build, check-types, lint, unit and E2E tests all pass.

## Landed

Working tree (the marker commit does not exist yet):
- Template: `.lumpcode/templates/main.ts` adds `withOpenPr`, which wraps `config.finish` when `OPEN_PR` is set. It runs the lump's own `finish`, then calls `openPr({ provider: 'github', branch, contexts, workspacePath, signal })` if `branch` is defined and logs a failed PR. It returns the lump's own result when the lump has a `finish`, and the PR result otherwise. `followup` passes through untouched. Tests are in `scripts/repo-template.unit.test.mjs`: no branch means no `openPr`; an aborted signal shows `openPr` is reached without calling `gh`; the lump's own `finish` result is kept; `followup` is left as is.
- CLI:
  - Removed `PostSetupWorkspaceFnInput.ts`, `PostTeardownWorkspaceFn.ts`, `utils/composeLumpWorkspaceFns/`, `jsConfigToRunLumpInput/testing/postWorkspaceHooks.unit.test.ts` and the `hooks/postTeardownWorkspace.js` fixture.
  - Edited `types/LumpJsConfig.ts`, `types/index.ts`, `utils/index.ts`, `jsConfigToRunLumpInput/{main,helpers}.ts`, `testing/testHelpers.ts`, `discoverBranch/main.ts`, `planLumpFromJsConfig/main.ts`, `validateLumpJsConfigFields/main.ts` and `cli-types/src/types.ts`.
  - Tests: `validateLumpJsConfigFields/unit.test.ts` covers both removed fields. `typedVariables.types.test.ts` adds `@ts-expect-error` probes. `planLumpFromJsConfig/unit.test.ts`, `runExecutor/integration.test.ts` and `runLumpFromLumpName/workflow.integration.test.ts` now use `finish` instead of the old hook.
- Recipes: removed `src/kit/openPrPostTeardown/`. `OPEN_PR_PROVIDERS` / `OpenPrProvider` now live in `openPr/main.ts` and are re-exported from `openPr/index.ts` and `kit/index.ts`. `listenPrComments/main.ts` imports from `../openPr`. `prKit.types.test.ts` checks that `openPrPostTeardown` is gone. `README.md` updated.
- Docs:
  - CLI `DOCS/`: `author/{recipes,workflows}.md`, `config/{advanced,lump,types}.md`, `examples/{backlogs,building-blocks,issue-queues}.md`, `reference/{packages,troubleshooting}.md`, `start/{overview,run}.md`.
  - `reference/migrate-0-12.md` has a new section: `postTeardownWorkspace*` becomes `finish` / `followup`.
  - Root `README.md` and `packages/apps/cli/README.md`.
- Website: `app/assets/install-prompt.md` (the user template now wraps `finish`), `app/utils/site.ts` (landing slides use `finish` + `openPr`), `seo/generateSeoFiles.ts`, `seo/installPrompt*.unit.test.ts`.
- Steering files: `AGENTS.md`, `.agents/skills/lumpcode/SKILL.md`, and in `.agents/memory/`: `domain/{recipes,repo-lumps}.md`, `code-conventions/{cli-framework,cli-conventions}.md`, `ontology/{lump,recipe,workspaces}.md`, `writing/{docs,website}.md`.
- Validation: `npm run build`, `check-types` and `lint` are clean. Unit tests pass for recipes, cli, cli-utils, website, lumpcode and core, plus `test:scripts`. `test:e2e:ci -w=@lumpcode/cli` passes (77 passed, 1 skipped).

## Gap

- `requirements.md` contradicts itself. Goal 1 and "Proposed behavior" say to wrap `finish` and not spawn a `followup` host. Testing strategy, technical approach step 1 and the acceptance criteria say to wrap `followup` with `openPr` via `once(..., 'template-open-pr')` and call `close()`. The landing follows the `finish` version, so there is no `once` / `close()` wrapper, and the template tests check the `finish` behavior instead.
- The scope went beyond the named packages. `packages/apps/website` (install prompt, landing slides, SEO line), `.agents/skills/lumpcode/SKILL.md` and several more memory files (`ontology/*`, `writing/*`, `code-conventions/cli-conventions.md`) still presented the removed API as current, which the "no active doc" acceptance criterion forbids. The install prompt also generated a template that would now fail to load.
- The new migration section maps `postTeardownWorkspace*` to `finish` (with `openPr`), and to `followup` / `onClose` only for long-lived listeners. The docs requirement wrote `followup` (`openPr` / `onClose`).
- `packages/recipes/CHANGELOG.md` still mentions `openPrPostTeardown` in its 0.11.0 entry. That entry is history and was left unchanged.

## Adjustments

- When the lump defines its own `finish`, `withOpenPr` returns that result rather than the PR result, so the lump's `followup` still gets the `finishResult` type it declared. The PR result is returned only when the lump has no `finish`. This resolves "returning the PR result or the lump's own `finish` result".
- A failed `openPr` is logged with `input.log` and does not throw (`openPr` never throws).
- Generated `packages/apps/website/public/**` files are gitignored and rebuilt by `generateSeoFiles` on a website build, so they are not part of the diff.

## Review

Problems found and fixed:
- **A throwing lump `finish` skipped the PR** (implementation error). `withOpenPr` awaited the lump's `finish` before calling `openPr`, so if that `finish` threw, the PR was never opened and the error went straight to `runFinish`. The template exists so that every repo lump opens its PR. Fix: `.lumpcode/templates/main.ts` now calls `openPr` from a `finally` through `openBranchPr`, then rethrows the error. When the lump has no `finish`, it returns the PR result directly, which removes the `pr as unknown as FR` cast on the shared path. New test in `scripts/repo-template.unit.test.mjs`, "still calls openPr when the lump's own finish throws, then rethrows". It failed before the fix (no `openPr failed` log).
- **The install prompt had the same bug** (implementation error). `packages/apps/website/app/assets/install-prompt.md` contained a copy of the wrapper. It now has the same `openBranchPr` + `finally` code and says the PR opens "even when that `finish` throws". `seo/installPrompt*.unit.test.ts` pass.
- **`IDEAS.yaml` still described the removed API as current** (implementation error, missed in the sweep). The `pr-comment-helper` idea called `openPrPostTeardown` "today's" helper. It now names `openPr`.

Checked and sound:
- Crash, kill -9, timeout: `finish` runs after the push under `runFinish`'s 5-minute timeout, and its `signal` goes to `openPr`. A timeout during the lump's own `finish` makes `openPr` return `openPr aborted`, which gets logged. A kill -9 between the push and `openPr` leaves a pushed branch with no PR. The old teardown hook had the same gap. It is accepted by choosing `finish` over `once()` in `followup`, and because `openPr` is idempotent, running it by hand later fixes it.
- Removed fields cannot be bypassed: `getJsConfigFromLumpName` runs `validateLumpJsConfigFields` (`REMOVED_IN_0_12` first) on the load path, and nothing else in `packages/` reads `postTeardownWorkspace*` (`git grep`).
- Tests attack each guarantee: both removed fields, including the module-path string and both fields at once, fail with the `REMOVED_IN_0_12` message. The template tests cover: no branch, pushed branch, own `finish` result kept, own `finish` throwing, `followup` untouched.
- Ambiguous spec: `requirements.md` says both `finish` and `followup` + `once`, and decision 17 says `openPr` throws. The landed `openPr` never throws and takes `finish`'s `signal`, so wrapping `finish` (Goal 1, Proposed behavior) is the consistent choice.
- Scope: the extra website, skill and memory edits are needed for the "no active doc" criterion. `packages/recipes/CHANGELOG.md` is history and stays unchanged.
- Simplification: no deletable abstraction is left. `LumpFinish` keeps `<V, RV, CV, C, P, FR>` inference. `openBranchPr` is shared by both branches of `withOpenPr`. `skipPostWorkspaceHooks`, `resolvePostWorkspaceHook` and `composeLumpWorkspaceFns` are fully gone.
- Validation after the fixes: `tsc -p .lumpcode/tsconfig.json`, `npm run lint`, `test:scripts` (89), website unit tests (38), and `repoLumps` + `validateLumpJsConfigFields` unit tests (57) pass.
