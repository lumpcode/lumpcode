# Learnings

## Expected

`desc.yml` (stages `testImpl`, `impl`) and `requirements.md` ask for a shared `Git<C>` (`fetch`, `commit`, `push({ to, force })`) on `WorkflowInput` (`Git<never>`), reusable as `Git<FollowupContext>` by `followup`. The pieces:

- types in core and cli-types
- `RunLumpInput.createGit` with an unlocked core fallback
- `createCliGit` as the single CLI owner, with `workflow` and `followup` roles and shared-mode dry run
- `LUMP_FOLLOWUP_COMMIT_PREFIX`, `formatFollowupCommitMessage` and `parseFollowupCommitContexts`
- workflow guide docs

The testing strategy lists: core unit tests for the marker helpers, a `Git<FollowupContextShape>` → `Git` type test, real-git integration tests for each `createCliGit` role and for shared mode, status and open-branch isolation, and a `runLump` `push: false` + `git.push({ to: otherBranch })` case. There is no `testPlan.md` or `expect.yml` for this ticket or its parent.

## Landed

The testImpl stage (no marker commit yet) added skipped tests, plus stubs that throw `not implemented` so the suites compile:

- Core stubs and types:
  - `packages/core/src/types/Git.ts`: `Git<C>` and `CreateGitInput` (`projectRoot`, `workspacePath`, `workBranch`), exported from `types/index.ts`.
  - `packages/core/src/helpers/followupCommitMarker/{main,index}.ts`: the real `LUMP_FOLLOWUP_COMMIT_PREFIX` plus throwing `formatFollowupCommitMessage` / `parseFollowupCommitContexts`, exported from `helpers/index.ts`.
- Core tests:
  - `followupCommitMarker/unit.test.ts`: covers format (single-line, trailing whitespace, body kept verbatim, never `LUMP: `, round-trip) and parse (no marker, ignores `LUMP: `, end-bounded, prefix-sharing lump names, regex escaping, several markers after a squash).
  - `types/Git.types.test.ts`: live, and already passes. Checks that `Git` = `Git<never>`, that `Git<FollowupContextShape>` extends `Git`, and the method shapes.
  - `usages/runLump/git.unit.test.ts`: covers the unlocked fallback (methods exposed, clean vs dirty commit, empty message, push validation and own-work-branch refusal, fetch). Also covers `commit` + `push({ to: 'feature/umbrella' })` with `push: false`, which keeps the commit on the remote branch, resets the work branch and leaves the context `toDo`. Another case checks that `createGit` receives `{ projectRoot, workspacePath, workBranch }`.
- CLI:
  - `packages/apps/cli/src/utils/createCliGit/{main,index}.ts`: `CreateCliGitInput<C>` as specified and a throwing `createCliGit`, exported from `utils/index.ts`.
  - `createCliGit/testing/testHelpers.ts`: a bare-origin fixture with a second clone, a warning-capturing logger, a lock context with `waitTimeoutMs: 500`, and the `holdGitLock` / `gitLockIsFree` probes.
  - `workflowRole.integration.test.ts`: covers fetch (mirror refs, `refs` filter, `[]` no-op, error), commit (clean, `add -A` with untracked and deleted files, verbatim message, empty message, runs under the lock), and push (to `origin/<to>`, missing `to`, invalid name, own work branch, non-fast-forward with and without `force`, runs under the lock).
  - `followupRole.integration.test.ts`: covers default `to`, the `requires "to"` error, invalid name, the local-then-remote closure order with both checks outside the lock, and no resurrection of a deleted remote branch. Also: local closed skips the remote check, another branch skips both checks, pushing the own branch is allowed, force, the commit suffix, verbatim commit without context, the zero-network `isClosedLocal` check before the lock, the closed-commit rejection, and fetch.
  - `sharedMode.integration.test.ts` (both roles): fetch updates tracking refs only. Commit and push warn with the specified messages and return without touching the checkout or `origin`.
  - `followupMarkerIsolation.integration.test.ts`: checks that `getContextStatuses` and `countOpenLumpBranches` do not change after followup commits on a feature branch, on `main`, and against an open lump branch.
  - `jsConfigToRunLumpInput/testing/createGit.unit.test.ts`: `createGit` wiring in dedicated and shared modes.
  - `src/types/Git.types.test.ts`: in-memory `ts.createProgram` probes for `WorkflowInput.git` being `Git<never>` in core, cli-types and `lumpcode`; kit-helper assignability; `RunLumpInput.createGit` optional; `LumpJsConfig` omitting it.

Results: core has 384 passing and 23 skipped tests. The touched CLI folders have 109 passing and 47 skipped. `npm run lint` and CLI `tsc` are clean once core is rebuilt. With the skips removed, every new case failed on the stubs, never on the fixtures.

## Gap

- No `workflows.md` docs change, and no `cli-types` `Git` re-export. Neither is testable as a skipped test, so both are left to `impl`. The cli-types re-export is still covered by the skipped probe in `src/types/Git.types.test.ts`.
- `WorkflowInput.git` and `RunLumpInput.createGit` are not added yet; adding them would mean threading the impl through core. The tests reach them through local `WithGit` / `WithCreateGit` casts, which `impl` can drop.
- `CreateGitInput` fields are not specified in requirements.md. This stage chose `{ projectRoot, workspacePath, workBranch }` because `createCliGit` needs `workBranch` to refuse self-pushes.
- The no-network-under-lock rule for `fetch` has no direct test, because `refreshRemoteTrackingRefs` takes the lock itself for its ref transaction. The rule is covered indirectly by reusing that helper.

## Adjustments

- The core fallback `fetch` test first passed without the impl, because `runLump` already refreshes tracking refs. It now also asserts that the workflow succeeded and that `fetch` resolved.
