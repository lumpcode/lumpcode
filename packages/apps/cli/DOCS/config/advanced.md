# Advanced

The order of a branch's work and what happens on failure. Read [Write a lump](../author/write-a-lump.md) and [Write a workflow](../author/workflows.md) first.

Every function field is a function: inline in `config.ts`, or imported there from another file.

## Branch order

After Lumpcode has a branch workspace:

1. `contexts` has already run, when the config loaded, and picked this batch.
2. [`prepare`](../author/workflows.md#prepare-and-finish-a-branch) (if set) runs once per branch; its return value is passed as `prepareResult`.
3. For each context, the `workflow`.
4. Marker `git add` + commit. A context that returned `push: false` is discarded instead (reset to the previous context's commit) and stays `toDo`. Next context.
5. Push, when at least one context was committed.
6. [`finish`](../author/workflows.md#prepare-and-finish-a-branch) (if set) runs in `finally` whenever `prepare` succeeded. Its JSON return value is passed to `followup` as `finishResult`.
7. `postTeardownWorkspaceFn` / `Command`, then generated workspace teardown (or handover to `followup`).

A thrown `prepare` skips the workflows and `finish`. A thrown workflow stops the branch: no further contexts, no push; `finish` and teardown still run, and their errors are logged without masking the run failure. What that means for the branch: [How a run works](../start/run.md#when-a-context-is-not-pushed).

`lump-plan` does not run `prepare`, `finish`, or the post-teardown hook, and never calls the workflow.

**Shared** loads and runs on this checkout (no pre-flight). **Dedicated** locked-preflights the clone to the scan branch before load (allowlist), then pre-flights `baseBranch` for the run. Signatures: [types](types.md).

## Custom commands

See [agents](../author/agents.md) for presets and a minimal module. Git mutations stay under the git-common-dir lock; hooks run outside it.

## Failure modes worth knowing

| What happened | Result |
| --- | --- |
| `prepare` threw | Workflows and `finish` skipped, no push. `reason: prepareThrew`. |
| Workflow returned `push: false` | That context only: discarded, stays `toDo`. The others run and are pushed. All of them `push: false`: nothing pushed, `nothingToDo`. [When a context is not pushed](../start/run.md#when-a-context-is-not-pushed). |
| Workflow threw | No git for that context, no further contexts, no push; `finish` still runs with `failed: true`. `reason: workflowThrew`. |
| Workflow ran past the lump `timeoutMillis` | The running call is stopped. Same as a throw. |
| Run aborted (Ctrl+C) | Same (`finish` runs with its own timeout). `reason: aborted`. |
| Discarding a `push: false` context failed | Hard fail, remaining contexts skipped. `reason: gitDiscardFailed`. |
| `gitAddCommitFn` failed / empty string / throw | Hard fail, remaining contexts skipped. |
| `git push` failed | Hard fail after `finish` and teardown. `reason: gitPushFailed`. |
| `finish` threw or timed out (`finishTimeoutMillis`, default 5 min) | Logged; never fails the run or blocks teardown / `followup`. `finishResult` is `undefined`. |
| Only workspace teardown failed | `workspaceTeardownFailed` unless an abort, push, or commit failure was already recorded. |

Ctrl+C on a manual `run`: first signal aborts, second force-exits. A worker mid-run refuses a graceful `stop` until you pass `--force` or wait for idle.
