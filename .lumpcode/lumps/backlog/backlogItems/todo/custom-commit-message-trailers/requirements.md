# Requirements: Custom commit messages and trailer markers

| Field | Value |
| --- | --- |
| **Backlog** | `backlog` · priority **40** · type **feature** |
| **Status** | Pending implementation |
| **Depends on** | — |
| **Packages** | `@lumpcode/core` (primary: `WorkflowResult.commitMessage`, `ContextResult`, `appendCommitTrailer`, commit-message writing in `runContextList`, `LUMP-Followup:` trailer helper), `@lumpcode/cli` (`LumpJsConfig.commitMessage`, shared-mode `[c]`, docs), `@lumpcode/cli-types` (re-export `LumpCommitMessageFn` and updated `LumpJsConfig` / `WorkflowResult`), `@lumpcode/recipes` (test-only: update `prFollowupLoop.integration.test.ts` for `LUMP-Followup:` trailer). `@lumpcode/dashboard` stays unchanged |

## Problem statement and motivation

Lumpcode currently writes `LUMP: <lumpName> - <contextName>` as line 1 of every context commit and appends ` - LUMP followup: <lumpName> - <contextName>` to line 1 of followup commits. Repositories enforcing Conventional Commits, Jira ticket prefixes, or subject-length limits reject these commits in `commit-msg` hooks and PR checks, and `git log --oneline` loses human-readable history.

`getContextStatus` already scans full commit bodies (`%B`), and `LUMP: <lumpName> - <contextName>` is already a valid RFC-822 git trailer and Conventional Commits footer. Separating the human-facing commit message from the marker line and placing markers as git trailers keeps subjects clean without changing status semantics or breaking history.

## Goals

- Allow workflows and lump configs to supply custom commit messages while Lumpcode appends `LUMP: <lumpName> - <contextName>` as a git trailer.
- Keep `LUMP: <lumpName> - <contextName>` as the marker line and the unconfigured default so existing repos and history require zero migration.
- Move followup context attribution off line 1 into a valid git trailer (`LUMP-Followup: <lumpName> - <contextName>`) while still reading legacy `LUMP followup:` lines.
- Honor the resolved `commitMessage` in single-context shared-mode `[c]` review commits without introducing synthetic context objects.

## Non-goals

- Adding a `commitMessage` field to `project.json` or `local.json`, or inventing a string placeholder template syntax (`{lump}` / `{context}`). `LumpJsConfig` is TypeScript/JS where native template literals are typed and sufficient.
- Customizing the `LUMP` marker prefix, trailer template, or `lump/` branch prefix (handled separately in `custom-marker-prefix` and `custom-branch-prefix`; trailer templates are deferred).
- Amending workflow-created commits; Lumpcode always creates a new commit at the end of a context.
- Switching marker detection from full-body `%B` matching to strict `%(trailers)` parsing (multi-commit GitHub squash merges place `Co-authored-by:` after individual commit bodies, which breaks strict trailing-block parsing while `%B` matching keeps working).
- Changing `context-status --setToFinished` or `openPr` default titles in `@lumpcode/recipes`.

## Proposed behavior and UX

### Net-new surface

| Surface | Addition | Why needed |
| --- | --- | --- |
| `@lumpcode/core` `WorkflowResult` & `ContextResult` | `commitMessage?: string` | Per-context subject/body from the workflow (or lump formatter); separate from `message` (which carries multi-line PR/run summaries). |
| `@lumpcode/core` helper | `appendCommitTrailer({ message, trailer })` | Single canonical trailer-block formatter shared by core commits, followup commits, and shared-mode `[c]`. |
| `@lumpcode/cli` `LumpJsConfig` | `commitMessage?: LumpCommitMessageFn<V, RV, CV>` | Per-lump commit message function (method-syntax bivariant on `LumpJsConfig`) with typed access to `context.variables`, `lumpVariables`, and normalized `result`. |

### 1. Trailer placement and deduplication

Status and followup markers must land in a valid git trailer block without breaking single-line Conventional Commits or duplicating an already-present marker.

- Canonical owner: `appendCommitTrailer({ message, trailer })` in `@lumpcode/core` (pure formatting helper; callers own domain-specific dedup checks).
- Formatting rules in `appendCommitTrailer`:
  - Normalize `\r\n` to `\n` and strip trailing whitespace/blank lines from `message`.
  - If the normalized `message` is empty, return `trailer` directly.
  - Split normalized `message` into paragraphs separated by one or more blank lines (`/\n[ \t]*\n/`).
  - A trailing paragraph is an existing git trailer block **only when `paragraphs.length >= 2`** (a subject paragraph, a blank line, and a trailing paragraph) **and** every non-empty line in the last paragraph matches `/^[A-Za-z0-9-]+:\s.+/`. Requiring `paragraphs.length >= 2` ensures single-line subjects such as `"feat: add retry"` or `"JIRA-123: fix auth"` always receive a blank line before the trailer.
  - If the last paragraph is an existing trailer block, append `\n<trailer>`; otherwise append `\n\n<trailer>`.
- Caller dedup guards:
  - Status commits (`commitContextChanges` and `commitSharedRunReview`): skip `appendCommitTrailer` when `commitMessageIncludesMarker(message, marker)` is already `true` (which covers the unconfigured `LUMP: <lumpName> - <contextName>` fallback).
  - Followup commits (`formatFollowupCommitMessage`): skip `appendCommitTrailer` when `parseFollowupCommitContexts({ message, lumpName })` already contains `contextName` (covering both `LUMP-Followup:` and legacy `LUMP followup:`).
- Reading status remains full-body `%B` matching via `commitMessageIncludesMarker` and `contextNamesAfterLumpPrefix`; never restrict parsing to strict `%(trailers)`.

### 2. Commit message resolution in runs

Authors need a clear precedence order from per-context workflow output down to lump defaults, with zero breaking change when nothing is configured.

```ts
// packages/core
export interface WorkflowResult<RV extends JsonObject = JsonObject> {
  succeeded?: boolean;
  push?: boolean;
  message?: string;
  /** Commit subject (or subject + body) for Lumpcode's context commit. Marker trailer is appended automatically. */
  commitMessage?: string;
  variables?: RV;
}
```

```ts
// packages/apps/cli (re-exported via @lumpcode/cli-types)
export type LumpCommitMessageFnInput<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
> = {
  lumpName: LumpName;
  context: Context<CV>;
  lumpVariables: V;
  baseBranch: BranchName;
  result: ContextResult<RV>['result'];
};

export type LumpCommitMessageFn<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
> = (input: LumpCommitMessageFnInput<V, RV, CV>) => string;
```

- On `LumpJsConfig`, declare `commitMessage` using method syntax (`{ commitMessage(input: LumpCommitMessageFnInput<V, RV, CV>): string }['commitMessage']`), matching `prepare`, `workflow`, `finish`, and `followup` so `LumpJsConfig<V, RV, CV, C, P, FR>` stays bivariantly assignable to bare `LumpJsConfig`.
- Precedence at context commit time (first non-empty trimmed string wins):
  1. `WorkflowResult.commitMessage`
  2. `LumpJsConfig.commitMessage(input)` — invoked in one place only: the CLI workflow wrapper in `jsConfigToRunLumpInput`, after normalizing `workflow`'s return value to `ContextResult['result']`. In dedicated mode it runs only when `normalized.push !== false`; in shared mode it runs for every completed context (since shared-mode `[c]` commits `notPushed` contexts too). If `workflow` returned a non-empty `commitMessage` or threw, `LumpJsConfig.commitMessage` is not called. If `LumpJsConfig.commitMessage` returns an empty/whitespace string, `commitMessage` is omitted on `result`.
  3. Marker fallback from `gitCommitMessageFn` (`LUMP: <lumpName> - <contextName>`).
- In `commitContextChanges`, compute `marker = gitCommitMessageFn(...)`, take `base = commitMessage?.trim() || marker`, and guard with `commitMessageIncludesMarker(base, marker)` before calling `appendCommitTrailer({ message: base, trailer: marker })`.
- Always create a new commit at the end of the context (`git add . && git commit --allow-empty`); never amend commits created by `workflow`.
- `gitCommitMessageFn` in `@lumpcode/core` continues returning only the marker line (`LUMP: <lumpName> - <contextName>`), because `getContextStatus` and `getToDoContextList` grep git history with its output.

Trace:
- `lump A` sets `commitMessage: ({ context }) => \`feat(${context.variables.scope}): ${context.name}\``
- Then `workflow` for `context X` returns `{ commitMessage: "feat: add flag" }`
- So `LumpJsConfig.commitMessage` is skipped and Lumpcode writes `"feat: add flag\n\nLUMP: A - X"` (blank line preserved even though `"feat: add flag"` matches `Key: value`)
- If `workflow` omits `commitMessage`, the CLI wrapper invokes `lump A`'s `commitMessage` with the normalized `result` and sets `result.commitMessage`, and core appends `\n\nLUMP: A - X`
- If neither `workflow` nor `lump A` sets `commitMessage`, Lumpcode writes `"LUMP: A - X"` (no duplicate trailer)

### 3. Sibling commit sites

- **Followup commits (`@lumpcode/core` `followupCommitMarker`)**:
  - Add `LUMP_FOLLOWUP_TRAILER_KEY = 'LUMP-Followup'` (valid RFC-822 trailer token; never matches `LUMP: `). Keep `LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: '` exported for backward compatibility.
  - `formatFollowupCommitMessage({ message, lumpName, contextName })` appends `LUMP-Followup: <lumpName> - <contextName>` via `appendCommitTrailer` (unless `parseFollowupCommitContexts` already finds `contextName` for `lumpName` in `message`), leaving line 1 untouched.
  - `parseFollowupCommitContexts({ message, lumpName })` uses a single combined alternation regex across `LUMP-Followup: <lumpName> - ` and legacy `LUMP followup: <lumpName> - ` (end-bounded on `[A-Za-z0-9_-]`), returning unique context names in order of appearance.
- **Shared-mode review commit (`[c]` in `commitSharedRunReview`)**:
  - Accepts optional `contextResults?: ContextResult[]` from `commands/run/main.ts` (never calls `LumpJsConfig.commitMessage` again and never synthesizes a fake `Context<CV>`).
  - When a single context ran (`contextNames.length === 1`) and the matching entry (`contextResults?.find((entry) => entry.context.name === contextNames[0])?.result.commitMessage?.trim()`) is non-empty, uses that message as the base and appends `LUMP: <lumpName> - <contextName>` via `appendCommitTrailer` (guarded by `commitMessageIncludesMarker`).
  - When multiple contexts ran or no single-context `commitMessage` is present, keeps today's `contextNames.map(c => getGitCommitMessage({ lumpName, contextName: c })).join('\n\n')` format unchanged.

## Technical approach

1. **`@lumpcode/core` trailer, followup, and result types**:
   - Add canonical `appendCommitTrailer` under `packages/core/src/helpers/appendCommitTrailer/main.ts` (re-exported from `@lumpcode/core`).
   - Update `packages/core/src/helpers/followupCommitMarker/main.ts` to write `LUMP-Followup: <lumpName> - <contextName>` via `appendCommitTrailer`, keep `LUMP_FOLLOWUP_COMMIT_PREFIX` exported, and parse both `LUMP-Followup:` and legacy `LUMP followup:` in one pass (deduplicated in order).
   - Add `commitMessage?: string` to `WorkflowResult` (`packages/core/src/types/Workflow.ts`) and include `'commitMessage'` in `ContextResult['result']` (`packages/core/src/types/ContextResult.ts`).
2. **`@lumpcode/core` run lifecycle**:
   - Preserve non-empty trimmed `commitMessage` (omitting the key when `undefined` or whitespace-only) in `normalizeWorkflowResult` (`packages/core/src/helpers/runContextList/contextWorkflow.ts`).
   - Pass `outcome.record.result.commitMessage` from `runContextList` (`packages/core/src/helpers/runContextList/main.ts`) into `commitContextChanges` (`packages/core/src/helpers/runContextList/gitHooks.ts`).
   - In `commitContextChanges`, write `marker` or `appendCommitTrailer({ message: base, trailer: marker })` when `base` does not already include `marker`.
3. **`@lumpcode/cli` lump config, validation, and shared review wiring**:
   - Add `LumpCommitMessageFnInput`, `LumpCommitMessageFn`, and method-syntax `commitMessage` to `packages/apps/cli/src/types/LumpJsConfig.ts`; export them from `packages/apps/cli/cli-types/src/types.ts`.
   - In `packages/apps/cli/src/utils/validateLumpJsConfigFields/main.ts`, reject non-function `commitMessage` with `'commitMessage must be a function.'` (do **not** add `commitMessage` to `MODULE_PATH_FIELDS`).
   - Place the workflow-wrapping helper in `packages/apps/cli/src/utils/jsConfigToRunLumpInput/helpers.ts` (keeping `main.ts` well under ESLint's 300-line limit). In `jsConfigToRunLumpInput/main.ts`, destructure `commitMessage` out of `config` before `...rest` and call the wrapper so that on non-empty fallback (skipping `push: false` in dedicated mode), it normalizes `returned`, passes `lumpName as LumpName` and `baseBranch as BranchName`, and omits whitespace-only returns.
   - Pass `contextResults` from `packages/apps/cli/src/commands/run/main.ts` into `packages/apps/cli/src/utils/commitSharedRunReview/main.ts`.

## Testing strategy

- **Unit (`@lumpcode/core`)**:
  - `appendCommitTrailer`: plain subject, single-line Conventional Commit (`feat: add retry`) and Jira prefix (`JIRA-123: fix`) receiving a blank line, multi-paragraph body, existing trailer block (`paragraphs.length >= 2`, e.g. `Co-authored-by:` / prior `LUMP:`), `\r\n` normalization, empty/whitespace input.
  - `followupCommitMarker`: writes `LUMP-Followup:` trailer on single-line Conventional Commit (`fix: review` keeps blank line) and existing trailer block; dedup when already present (new or legacy); never matches `commitMessageIncludesMarker` for `LUMP: `; `parseFollowupCommitContexts` parses new trailer, legacy line-1 suffix, and mixed squashes deduplicated in order of appearance (updating existing duplicate-order expectation in `followupCommitMarker/unit.test.ts`).
  - `runContextList` (`packages/core/src/helpers/runContextList/testing/commitMessage.unit.test.ts` — sibling file, since `general.unit.test.ts` is near the 500-line lint limit): `WorkflowResult.commitMessage` writes subject + `LUMP:` trailer; omitted/whitespace `commitMessage` writes single line without duplicate trailer; workflow that already committed still gets a new commit (no amend).
- **Unit (`@lumpcode/cli`)**:
  - `validateLumpJsConfigFields`: accepts function `commitMessage`, rejects string with `'commitMessage must be a function.'` (not a 0.12 module-path error), rejects other non-function values.
  - `jsConfigToRunLumpInput` (`packages/apps/cli/src/utils/jsConfigToRunLumpInput/testing/general.unit.test.ts`): `WorkflowResult.commitMessage` wins over `LumpJsConfig.commitMessage`; `LumpJsConfig.commitMessage` receives normalized `result` and is skipped on `push: false` (dedicated) or throw; runs in shared mode.
  - `commitSharedRunReview` and `commands/run/unit.test.ts`: single-context `result.commitMessage` + `LUMP:` trailer, multi-context default preserved, unconfigured single-context default preserved, `handlerMaker` passes `contextResults`.
  - Type check (`npm run check-types`): verifies `LumpJsConfig<V, RV, CV>` stays assignable to `LumpJsConfig` (`defineRecipe` and `agentPromptOptions.types.test.ts`).
- **Integration (`@lumpcode/cli` & `@lumpcode/recipes`)**:
  - Update existing line-1 `LUMP followup:` assertions to verify clean `%s` subject + `LUMP-Followup:` trailer in `%B` in:
    - `packages/recipes/src/kit/prFollowupLoop.integration.test.ts`
    - `packages/apps/cli/src/utils/createCliGit/testing/followupRole.integration.test.ts`
    - `packages/apps/cli/src/utils/createFollowupInput/testing/branch.integration.test.ts`
  - Add `LUMP-Followup:` trailer + legacy `LUMP followup:` coverage in `packages/apps/cli/src/utils/createFollowupInput/testing/contexts.integration.test.ts`.
  - Dedicated run integration test verifying real git `%s`/`%B`, `getContextStatus` (`branchPushed` and `finished` after merge and after simulated multi-commit GitHub squash with trailing `---------` + `Co-authored-by:`), and `countOpenLumpBranches`.
- **E2E (`npm run test:e2e:ci -w=@lumpcode/cli`)**:
  - Run full CLI E2E suite after bundle build.

## Docs updates

- `packages/apps/cli/DOCS/config/lump.md`: document `commitMessage` function and `WorkflowResult.commitMessage`, noting that `LUMP:` is appended as a git trailer and never duplicated, and link to `start/run.md#where-done-lives` for keeping markers across squashes and rebases.
- `packages/apps/cli/DOCS/author/workflows.md`: add `commitMessage` to the `WorkflowResult` return-fields list.
- `packages/apps/cli/DOCS/config/types.md`: add `commitMessage` to `WorkflowResult` / context result types and document `LumpCommitMessageFn`.
- `packages/apps/cli/DOCS/author/followups.md`: update commit attribution from line-1 suffix to `LUMP-Followup:` trailer (noting legacy `LUMP followup:` remains recognized).
- `packages/apps/cli/DOCS/start/run.md`: in "Where 'done' lives" (canonical section), note that `LUMP:` can live as a git trailer and call out what drops it: squash-merge settings that use "PR title" or "PR title and description" instead of commit messages (unless the PR title/body keeps the `LUMP:` line, e.g. when customizing both `commitMessage` and `openPr.title`), `git rebase -i` `fixup`, and manual message rewrites.
- `packages/apps/cli/DOCS/start/terms.md`: note that the `LUMP:` marker line can live as a trailer and link to `start/run.md#where-done-lives` for squash/rebase rules.

## Acceptance criteria

- A lump returning `{ commitMessage: "feat: add retry" }` from `workflow` (or returning one from `LumpJsConfig.commitMessage`) produces a commit whose subject is `feat: add retry`, followed by a blank line and `LUMP: <lump> - <context>` in the trailer block, with `WorkflowResult.commitMessage` taking precedence over `LumpJsConfig.commitMessage`.
- When neither `workflow` nor `LumpJsConfig` sets `commitMessage`, commits remain exact single-line `LUMP: <lump> - <context>` with no duplicate trailer.
- Single-context shared-mode `[c]` uses the resolved `result.commitMessage` with the `LUMP:` trailer; multi-context and unconfigured shared-mode `[c]` preserve today's `LUMP:` marker format.
- A commit produced by `git.commit({ message, context })` in `followup` keeps line 1 unchanged, appends `LUMP-Followup: <lump> - <context>` as a trailer (with a blank line after single-line subjects such as `fix: review`), does not trigger `LUMP:` status or open-branch counting, and resolves through `contexts.ofCommit(sha)` (alongside legacy `LUMP followup:` commits).
- `getContextStatus`, `countOpenLumpBranches`, `buildContextStatusRecord`, and `clean --contextName` classify trailer-marked commits accurately after fast-forward, merge, rebase, and multi-commit GitHub squash merges (including a trailing `Co-authored-by:` block).
- `npm run check-types` passes with `LumpJsConfig<V, RV, CV>` remaining assignable to `LumpJsConfig`.
- No second trailer-formatting implementation exists outside `appendCommitTrailer` (`@lumpcode/core`).
