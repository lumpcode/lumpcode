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
7. Workspace teardown: the execution worktree is removed, unless the lump has a [`followup`](../author/followups.md), which keeps it until the branch closes.

A thrown `prepare` skips the workflows and `finish`. A thrown workflow stops the branch: no further contexts, no push; `finish` and teardown still run, and their errors are logged without masking the run failure. What that means for the branch: [How a run works](../start/run.md#when-a-context-is-not-pushed).

`lump-plan` does not run `prepare` or `finish`, and never calls the workflow.

Where this happens depends on the mode. A laptop `run` (`shared`) loads the lump and runs it in your checkout as it is. A worker (`dedicated`) loads the lump in a discovery worktree on the latest commit of the discovery branch, then runs it in an execution worktree on a new branch off `baseBranch`. See [How a run works](../start/run.md#one-run-step-by-step). Signatures: [types](types.md).

## Custom commands

Presets and a minimal custom module: [Agents](../author/agents.md).

## Failure modes worth knowing

| What happened | Result |
| --- | --- |
| `prepare` threw | Workflows and `finish` skipped, no push. `reason: prepareThrew`. |
| Workflow returned `push: false` | That context only: discarded, stays `toDo`. The others run and are pushed. All of them `push: false`: nothing pushed, `nothingToDo`. [When a context is not pushed](../start/run.md#when-a-context-is-not-pushed). |
| Workflow threw | No git for that context, no further contexts, no push; `finish` still runs with `failed: true`. `reason: workflowThrew`. |
| Workflow ran past the lump `timeoutMillis` | The running call is stopped. Same as a throw. |
| Run aborted (Ctrl+C) | Same (`finish` runs with its own timeout). `reason: aborted`. |
| Discarding a `push: false` context failed | Hard fail, remaining contexts skipped. `reason: gitDiscardFailed`. |
| The marker commit failed | Hard fail, remaining contexts skipped. `reason: gitAddCommitFailed`. |
| `git push` failed | Hard fail after `finish` and teardown. `reason: gitPushFailed`. |
| `finish` threw or timed out (`finishTimeoutMillis`, default 5 min) | Logged; never fails the run or blocks teardown / `followup`. `finishResult` is `undefined`. |
| Only workspace teardown failed | `workspaceTeardownFailed` unless an abort, push, or commit failure was already recorded. |

Ctrl+C on a manual `run`: first signal aborts, second force-exits. On a worker, `lumpcode stop` lets running runs finish and push before the worker stops; `stop --force` stops them too, pushes nothing, and puts their contexts back to `toDo`. See [`lumpcode stop`](../reference/commands.md#lumpcode-stop).
