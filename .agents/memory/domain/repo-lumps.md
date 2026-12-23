# Repo lumps

The 13 lumps this repo runs on itself under `.lumpcode/lumps/`.

### Dogfooding & shared template
- **Nightly pin**: this repo's worker runs global `lumpcode@nightly`, and `.lumpcode/package.json` pins `lumpcode` to an exact nightly outside root workspaces. All `.lumpcode/` imports must come from `'lumpcode'` only (never `@lumpcode/*`) so broken workspace changes cannot break the worker. Bump together via `npm run lumps:pin-nightly` + `sudo npm i -g lumpcode@nightly && lumpcode restart` (`DOCS/publishing.md`); CI and `npm run worktree` run `npm run lumps:install`.
- **Shared wrapper (`.lumpcode/templates/main.ts`)**: wraps every lump except `ideasToBacklog`. Applies `TEMPLATE_AGENT` (`claude-code`, `claude-opus-5-5`, `--effort medium`, `permissionMode: 'bypassPermissions'` — needed because `acceptEdits` denies shell checks, while git commit/push stay denied) **only** when resolved `command === 'claude-code'`, merging `agent.options` per top-level key and preserving `C`. When `OPEN_PR` is `true`, wraps the lump's `finish` (`withOpenPr`): runs the lump's own `finish` first, then `openPr({ provider: 'github', ... })` when `branch` is set; returns the lump's own `finish` result when it has one (so its `followup` keeps its `finishResult`), else the PR result. Never adds a `followup`. Generics `<V, RV, CV, C, P, FR>`. Worktree prep stays in `.lumpcode/project.json` (`envFiles`, `refreshCommand`).
- **Worker permissions invariant**: if `learnings.md` reports checks could not run due to approval prompts, fix agent permissions in `.lumpcode/templates/main.ts` — do not treat it as a normal code gap.

### Active lumps
- **Worker group (`.lumpcode/groups/main.json`)**: `backlog` and `bugfixes` on `dev` every 5 min. All other lumps run manually via `lumpcode run`.
- **`backlog`, `qol`, `bugfixes`**: `featureBacklog` with `prompts: learningsPrompts(...)` (`.lumpcode/helpers/learningsPrompts.ts`, appending `capture-learnings` instructions).
  - `backlog` (4 h timeout): adds `expect-test.yml` / `expect.yml` prompt hints, runs a second fresh reviewer session (`implWithReview`) before `retryUntilGreen`, and validates with `build && check-types && lint && test -w=@lumpcode/cli && test:e2e:ci -w=@lumpcode/cli`.
  - `qol` & `bugfixes`: validate with `build && check-types && lint && test -w=@lumpcode/cli`.
- **`docs`**: generic `backlog` (`implementation` stage only, `discoveryBranch: 'dev'`, `baseBranch: 'dev'`); edits website/docs/READMEs following `.agents/memory/writing/`.
- **`ideasToBacklog`**: plain `defineConfig` launching Cursor cloud agent (`@cursor/sdk`, `CURSOR_API_KEY` required) to triage `IDEAS.yaml` into `backlog` / `docs` / `qol` / `bugfixes`; `disabled` when every lane has `> 3` todo dirs.
- **`autoTriage`**: `claude-opus-5-5-high`, `auto-triage` skill, gate in `.lumpcode/helpers/workerQueue.ts` (unblocked ideas + lane `< 5` `desc.yml` todos, or todo missing `requirements.md` without `manualReq`). Checks `node .lumpcode/helpers/manualReqTodo.mjs` (`push: false` on failure).
- **`bugHunter`**: `grok-4.7-xhigh`, `bug-hunter` skill, runs while `bugfixes` has `< 5` `desc.yml` todos.
- **`polisher`, `writer`, `trimmer`**: `grok-4.7-xhigh`, ephemeral contexts via `explanationWorkflow` (`.lumpcode/helpers/explanationWorkflow.ts`); `polisher` and `writer` are currently `disabled: true`. `polisher` & `trimmer` validate `build && check-types && lint`; `writer` has no check.
- **`presetSmoke`**: uses `grok` (non-template agent, omits model/effort/permissions) to smoke-test session resume + `requireArtifact('OVERVIEW.md')`. Config comment notes flipping `disabled` for one-off `lumpcode run presetSmoke` (currently `disabled: false` in config).
- **`abstractionFinder` & `abstractionImplementer`**: `abstractionFinder` / `abstractionBacklog` pair (`discoveryBranch: 'dev'`, `maxPendingAbstractions: 1`, `fallow dupes` scan -> `find-cli-abstractions` skill).

### Helpers & test guards
- Shared repo lump code lives in `.lumpcode/helpers/` (`workerQueue.ts`, `learningsPrompts.ts`, `explanationWorkflow.ts`, `manualReqTodo.mjs`) and `.lumpcode/templates/`.
- Guarded by `packages/apps/cli/src/commands/lump-plan/repoLumps.unit.test.ts` (plans every repo lump with zero warnings), `scripts/repo-template.unit.test.mjs`, and `scripts/explanation-workflow.unit.test.mjs`.
