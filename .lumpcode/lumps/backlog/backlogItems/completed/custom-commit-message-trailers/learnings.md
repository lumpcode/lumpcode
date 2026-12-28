# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`), `requirements.md`, and `expect.yml` (no `testPlan.md`). Lumpcode should keep the human commit subject clean. `LUMP: <lump> - <context>` goes on as a git trailer through a single `appendCommitTrailer` helper in `@lumpcode/core`. The resolved message comes from `WorkflowResult.commitMessage`, then `LumpJsConfig.commitMessage`, then the bare marker. Followup commits get a `LUMP-Followup:` trailer, and the legacy `LUMP followup:` stays readable. Shared-mode `[c]` uses a single context's `result.commitMessage`. testImpl: skipped tests for every listed test file plus the minimum compile surface. impl: make them pass, plus the docs.

## Landed

### testImpl

Landed in `LUMP: backlog - custom-commit-message-trailers_testImpl` (#700). New cases were `it.skip`.

- Core tests: `appendCommitTrailer/unit.test.ts` (new, 9 cases: plain subject, `feat:` / `JIRA-123:` single-line subjects, prose body, `Co-authored-by` block, 2-paragraph trailer block, mixed last paragraph, whitespace-only blank lines, CRLF, empty input). `followupCommitMarker/unit.test.ts`: line-1 suffix format tests replaced by skipped trailer tests (blank line after `fix: review`, joining a trailer block, dedup for the new and legacy forms, appending for another lump/context, no `commitMessageIncludesMarker` match, round-trip), plus skipped `LUMP-Followup:` parsing and the in-order deduplicated mixed squash. `runContextList/testing/commitMessage.unit.test.ts` (new): uses a real git commit fn to cover the subject + trailer, joining a multi-paragraph trailer block, omitted or whitespace fallback, no duplicate marker, the trimmed `result.commitMessage`, and no amend of a commit made by the workflow.
- CLI tests: `validateLumpJsConfigFields/unit.test.ts` (function accepted, strings and other non-functions fail with `'commitMessage must be a function.'`). `jsConfigToRunLumpInput/testing/general.unit.test.ts` (precedence, normalized `result` input including a void return, whitespace on either side, dedicated `push: false` and throw skip, shared mode calls it for `push: false`). `commitSharedRunReview/unit.test.ts` (single context with trailer, no duplicate marker, multi-context default, unconfigured or blank default). `createFollowupInput/testing/contexts.integration.test.ts` (`ofCommit` via `git.commit({ context })` trailer and a mixed squash). New `runLumpFromJsConfig/commitMessageTrailers.integration.test.ts`: a real dedicated run through `jsConfigToRunLumpInput` + `runLump` with a bare remote, checking `%s` / `%B`, `getContextStatuses` and `countOpenLumpBranches` before and after a `--no-ff` merge and after a simulated multi-commit GitHub squash with `---------` + `Co-authored-by:`.
- Invalidated live assertions: `followupRole.integration.test.ts` now has a skipped trailer version and the old case is gone. `createFollowupInput/testing/branch.integration.test.ts` and `recipes/src/kit/prFollowupLoop.integration.test.ts` now check `parseFollowupCommitContexts(%B)` live, which holds under both formats.
- Compile surface: throwing stub `appendCommitTrailer` (+ `index.ts`, helpers barrel), `LUMP_FOLLOWUP_TRAILER_KEY`, `commitMessage?` on `WorkflowResult` / `ContextResult['result']`, `LumpCommitMessageFnInput` / `LumpCommitMessageFn` / method-syntax `commitMessage` on `LumpJsConfig` (re-exported from `cli-types`), and an optional unused `contextResults` input on `commitSharedRunReview`.
- Checks: `npm run check-types`, `npm run lint`, and the touched suites pass.

### impl

Working tree; the marker commit for this stage does not exist yet. All testImpl skips are removed and every touched suite passes.

- Core: `appendCommitTrailer/main.ts` (real helper: CRLF, trimEnd, `/\n[ \t]*\n/` paragraphs, trailer block only when there are 2+ paragraphs and every non-empty line matches `Key: value`). `followupCommitMarker/main.ts`: `formatFollowupCommitMessage` appends `LUMP-Followup:` through `appendCommitTrailer` and skips it when `parseFollowupCommitContexts` already names the context. The parser uses one alternation regex for both forms and dedups with a `Set`. `runContextList/contextWorkflow.ts` keeps a trimmed non-blank `commitMessage`. `runContextList/contextLoop.ts` passes `outcome.record.result.commitMessage`. `runContextList/gitHooks.ts` `commitContextChanges` uses `base = commitMessage?.trim() || marker` and appends the marker unless `commitMessageIncludesMarker(base, marker)`.
- CLI: `jsConfigToRunLumpInput/helpers.ts` adds `wrapWorkflowWithCommitMessage`. It skips the lump fn when the workflow commitMessage is non-blank, normalizes the result, skips `push: false` unless mode is `shared`, and omits blank returns. `jsConfigToRunLumpInput/main.ts` destructures `commitMessage` and wraps `workflow`. `validateLumpJsConfigFields/main.ts` adds `'commitMessage must be a function.'`. `commitSharedRunReview/main.ts` adds `sharedReviewCommitMessage`: one context with a non-blank `result.commitMessage` gets the message plus the `LUMP:` trailer, otherwise the joined markers. `commands/run/main.ts` passes `contextResults`, and its `[c]` test now asserts that.
- Docs: `config/lump.md` (`commitMessage` field row and a rewritten "Commit message" section with precedence and an example), `author/workflows.md`, `config/types.md` (`commitMessage` on `WorkflowResult` and both `result` shapes, plus `LumpCommitMessageFn`), `author/followups.md` (`LUMP-Followup:` trailer, legacy line still read), `start/run.md` (Where "done" lives: trailer placement and what drops it), `start/terms.md`.
- Checks: `npm run check-types`, `npm run lint`, and the core (421), cli (2035/2036) and recipes (183) suites pass. The one cli failure is `runFollowupHost.integration.test.ts` "marked closed … while followup() still runs", a timing flake under full-suite load that passes 3/3 in isolation. `npm run test:e2e:ci -w=@lumpcode/cli` passes (77, 1 skipped).

## Gap

### testImpl

- Not touched in this stage (impl-only per `expect.yml`): `contextWorkflow.ts`, `gitHooks.ts`, `runContextList/main.ts`, `jsConfigToRunLumpInput/helpers.ts` / `main.ts`, `run/main.ts`, `validateLumpJsConfigFields/main.ts`, and all `DOCS/` pages.
- Touched early, beyond tests: `followupCommitMarker/main.ts` (+3, constant only), `Workflow.ts` / `ContextResult.ts`, `LumpJsConfig.ts` (+30 vs 24), `cli-types/src/types.ts`, and `commitSharedRunReview/main.ts` (+3, signature only). Without these type and stub additions the suites would not compile.
- Review cleanup: removed low-value/redundant tests (constant-mirroring `LUMP_FOLLOWUP_TRAILER_KEY` export test, `prFollowupLoop` standalone test of a test-local stub, duplicate `followupCommitMarker` formatting/legacy tests, duplicate `branch.integration` and `contexts.integration` cases, `MODULE_PATH_FIELDS` internal-constant check, and copy-pasted `commands/run` mock test — `impl` should add `contextResults` to the existing `[c]` test in `commands/run/unit.test.ts`).

### impl

- The context commit call site is `runContextList/contextLoop.ts` (`runContextAndCommit`), not `runContextList/main.ts` as `expect.yml` lists. `main.ts` is untouched.
- Test edits beyond unskipping: `createCliGit/testing/followupRole.integration.test.ts` quotes `--format="%(trailers:…)"`, because the parentheses broke the `execSync` shell. `commands/run/unit.test.ts` adds `contextResults` to the existing `[c]` assertion, as testImpl asked.
- Line counts are mostly below the estimates: `appendCommitTrailer/main.ts` is about 18 lines (vs 45), `gitHooks.ts` +15/-2, `commitSharedRunReview/main.ts` +23/-7, `jsConfigToRunLumpInput/helpers.ts` +26, `main.ts` +13. The docs are smaller than estimated (`workflows.md` +1 table row).


## Review

### Problems found

- **Trailer glued to the subject after leading blank lines** (implementation error, spec gap: the spec only says to strip trailing whitespace). `appendCommitTrailer` used `trimEnd()`, so `'\n\nfix: review'` split into `['', 'fix: review']`: two paragraphs, the last one looks like `Key: value`, and the trailer was joined with a single `\n`. Git drops leading blank lines, so the subject became `fix: review LUMP-Followup: …`. Core and the CLI trim the context commit messages before this call, but followup `git.commit({ message, context })` passes the message through untrimmed. Fix: `appendCommitTrailer/main.ts` now uses `.trim()`. New case in `appendCommitTrailer/unit.test.ts`, which fails without the fix.
- **Stale `LUMP followup:` JSDoc** (implementation error): `core/src/types/Followup.ts` (`ofCommit`) and `createFollowupInput/contexts.ts` now name the `LUMP-Followup:` trailer, with the legacy line still read.
- **`config/lump.md` `workflow` row** (docs gap): its return shape now lists `commitMessage`.

### Checked and sound

- Crash, kill -9, timeout, signal: each commit is still a single `git add . && git commit` (core context commit and shared `[c]`). A crash before it leaves the context `toDo`, as before. A workflow timeout or abort leaves the wrapper running and the lump `commitMessage` fn called late, but core ignores its result.
- Other readers: every status reader (`getContextStatus`, `buildContextStatusRecord`, `countOpenLumpBranches`, `clean`, `ofCommit`) greps `%B`. Nothing outside the change parses `%s` (`parseGitLogHashSubjectLines` has no caller). `LUMP-Followup: ` never matches the `LUMP: ` prefix grep.
- User code placement: `LumpJsConfig.commitMessage` runs inside the wrapped workflow, in the same process as `workflow`, and never in the followup host or worker supervisor.
- Precedence: workflow over lump fn over marker, with blank values falling through at each step (wrapper, `normalizeWorkflowResult`, `commitContextChanges`). Dedicated `push: false` and throws skip the lump fn, and shared mode calls it. All of this is covered by `jsConfigToRunLumpInput` and core `commitMessage.unit.test.ts` against a real git repo.
- Dedup: the status guard (`commitMessageIncludesMarker`) and the followup guard (`parseFollowupCommitContexts`) are end-bounded, so `ctx` does not match `ctx-2`. The unconfigured default stays the exact single line.
- Shared `[c]`: a single context with `result.commitMessage` gets the message plus the trailer. Multi-context or unconfigured runs keep the joined markers. `run/main.ts` passes `contextResults`.
- Ambiguity the spec does not cover: a throwing `LumpJsConfig.commitMessage` fails the context like a throwing workflow. It does not fall back to the marker. This is consistent with "a thrown error" in `workflows.md` and stays visible. No test pins it.
- Ambiguity the spec does not cover: a user `commitMessage` may name another context's `LUMP:` marker and mark it finished. Workflows could already do this with their own `git commit`, so this is not a new risk.
- Abstractions: `wrapWorkflowWithCommitMessage` and `sharedReviewCommitMessage` are minimal. The `includes ? base : appendCommitTrailer` guard appears twice (core, shared `[c]`), as the spec puts dedup on callers, so it is left as is. The `onlyContextName === undefined` check is only TS narrowing.
- Tests check behavior through real git (`%s` / `%B`, status after merge and after a squash with `Co-authored-by:`). A race test does not apply because the change adds no concurrent state.
