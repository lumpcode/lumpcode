# Repo lumps

The 14 lumps this repo runs on itself under `.lumpcode/lumps/`.

### Dogfooding & shared template
- **Nightly pin**: this repo's worker runs global `lumpcode@nightly`, and `.lumpcode/package.json` pins `lumpcode` to an exact nightly outside root workspaces. All `.lumpcode/` imports must come from `'lumpcode'` only (never `@lumpcode/*`) so broken workspace changes cannot break the worker. Bump together via `npm run lumps:pin-nightly` + `sudo npm i -g lumpcode@nightly && lumpcode restart` (`DOCS/publishing.md`); CI and `npm run worktree` run `npm run lumps:install`.
- **Shared wrapper (`.lumpcode/templates/main.ts`)**: wraps every lump except `ideasToBacklog`. Applies `TEMPLATE_AGENT` (`claude-code` with the flagship model tier at `--effort medium` and `permissionMode: 'bypassPermissions'` — needed because `acceptEdits` denies shell checks, while git commit/push stay denied) **only** when resolved `command === 'claude-code'`, merging `agent.options` per top-level key and preserving `C`. When `OPEN_PR` is `true`, wraps the lump's `finish` (`withOpenPr`): runs the lump's own `finish` first, then `openPr({ provider: 'github', ... })` when `branch` is set; returns the lump's own `finish` result when it has one (so its `followup` keeps its `finishResult`), else the PR result. Also attaches `prCommentsFollowup` (`.lumpcode/templates/prCommentsFollowup.ts`) when the lump defines no custom `followup`: listens for inline GitHub PR review comments (`listenPrComments`), ignores replies carrying `<!-- lumpcode-followup -->`, fast-forwards the branch, prompts a `'pr-review'` session, commits/pushes if changed, and replies on the thread with `<!-- lumpcode-followup -->`. Generics `<V, RV, CV, C, P, FR>`. Worktree prep stays in `.lumpcode/project.json` (`envFiles`, `refreshCommand`).
- **Worker permissions invariant**: if `learnings.md` reports checks could not run due to approval prompts, fix agent permissions in `.lumpcode/templates/main.ts` — do not treat it as a normal code gap.

### Active lumps
- **Worker groups**:
  - `.lumpcode/groups/main.json` (`dev`, `*/5 * * * *`): `backlog`, `bugfixes`, `abstractionImplementer`, `prOrchestrator`.
  - `.lumpcode/groups/background.json` (`dev`, `*/5 * * * *`): `bugHunter`, `polisher`, `trimmer`, `writer`, `abstractionFinder`.
  - All other lumps (`qol`, `docs`, `autoTriage`, `ideasToBacklog`) run manually via `lumpcode run`.
- **`backlog`, `qol`, `bugfixes`**: `featureBacklog` with `prompts: learningsPrompts(...)` (`.lumpcode/helpers/learningsPrompts.ts`, appending `capture-learnings` instructions).
  - `backlog` (4 h timeout): adds `expect-test.yml` / `expect.yml` prompt hints, runs a second fresh reviewer session (`implWithReview`) before `retryUntilGreen`, and validates with `build && check-types && lint && test -w=@lumpcode/cli && test:e2e:ci -w=@lumpcode/cli`.
  - `bugfixes`: validates with `ALL_UNITS_VALIDATE_COMMAND` (`.lumpcode/helpers/validateCommands.ts`: `build`, `check-types`, `lint`, plus unit tests for `core`, `cli-utils`, `recipes`, `dashboard`, `cli`, `lumpcode`).
  - `qol`: validates with `build && check-types && lint && test -w=@lumpcode/cli`.
- **`docs`**: generic `backlog` (`implementation` stage only, `discoveryBranch: 'dev'`, `baseBranch: 'dev'`); edits website/docs/READMEs following `.agents/memory/writing/`.
- **`bugHunter`, `polisher`, `trimmer`, `writer`**: ephemeral contexts (`maximumNumberOfConcurrentBranches: 2`) via `reportWorkflow` (`.lumpcode/helpers/reportWorkflow.ts`): writes the PR report to a gitignored scratch file under `.lumpcode/.cache/`, returns it as `WorkflowResult.message` so `openPr` puts it directly in the GitHub PR body (zero committed report files, zero conflicts), and injects open PR bodies via `gh pr list` into the prompt to avoid duplicates.
  - `bugHunter`: flagship model at `--effort high`, finds and fixes 1 reproducible bug with a regression test (`allowNoChange: true` → `push: false` when no bug is found), validates with `ALL_UNITS_VALIDATE_COMMAND`.
  - `trimmer`: flagship model at `--effort high`, seeded with `fallow dead-code` for cohesive ~40–250-line trims (dead clusters, single-caller wrappers, unused deps, legacy remnants; `allowNoChange: true` below minimum bar), validates with `ALL_UNITS_VALIDATE_COMMAND`.
  - `polisher`: template default (flagship model, `--effort medium`), validates with `ALL_UNITS_VALIDATE_COMMAND`.
  - `writer`: template default (flagship model, `--effort medium`), no code check.
- **`prOrchestrator`**: long-lived `push: false` followup coordinator (`listFollowups`), watches open non-draft `lump/*` PRs targeting `dev` every 5 min, merges `origin/dev` into `CONFLICTING` PRs (resolving conflicts with an ephemeral session + `ALL_UNITS_VALIDATE_COMMAND`, caching failed `(pr, devSha, headSha)` pairs in `state`).
- **`abstractionFinder` & `abstractionImplementer`**: `abstractionFinder` / `abstractionBacklog` pair (`discoveryBranch: 'dev'`, `maxPendingAbstractions: 1`, `fallow dupes` scan -> `find-cli-abstractions` skill; `abstractionImplementer` validates with `CLI_VALIDATE_COMMAND`).
- **`ideasToBacklog`**: plain `defineConfig` launching Cursor cloud agent (`@cursor/sdk`, `CURSOR_API_KEY` required) to triage `IDEAS.yaml` into `backlog` / `docs` / `qol` / `bugfixes`; `disabled` when every lane has `> 3` todo dirs.
- **`autoTriage`**: flagship model at `--effort high`, `auto-triage` skill, gate in `.lumpcode/helpers/workerQueue.ts` (unblocked ideas + lane `< 5` `desc.yml` todos, or todo missing `requirements.md` without `manualReq`). Checks `node .lumpcode/helpers/manualReqTodo.mjs` (`push: false` on failure).
- **`presetSmoke`**: uses `grok` (non-template agent, omits model/effort/permissions) to smoke-test session resume + `requireArtifact('OVERVIEW.md')`. Kept `disabled: true` in config (flip to `false` only for one-off `lumpcode run presetSmoke`).

### Helpers & test guards
- Shared repo lump code lives in `.lumpcode/helpers/` (`workerQueue.ts`, `learningsPrompts.ts`, `reportWorkflow.ts`, `validateCommands.ts`, `manualReqTodo.mjs`) and `.lumpcode/templates/` (`main.ts`, `prCommentsFollowup.ts`).
- Guarded by `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts` (plans every repo lump with zero warnings), `scripts/repo-template.unit.test.mjs`, and `scripts/explanation-workflow.unit.test.mjs`.
