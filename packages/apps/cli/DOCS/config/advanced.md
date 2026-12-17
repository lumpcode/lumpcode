# Advanced

When hooks run around the workflow, how state flows through a context, and what happens on failure. Read [Write a lump](../author/write-a-lump.md) and [Write a workflow](../author/workflows.md) first.

Every `*Fn` is an inline function in `config.js` / `config.ts`, or a string path to a module whose default export is that function. Paths are relative to the lump folder.

## When hooks run

After Lumpcode has a todo list and a branch workspace:

1. `postSetupWorkspaceFn` / `postSetupWorkspaceCommand` once, for preparation only the workflow needs (for example seeding a database). On a worker, dependency installs belong in [`refreshCommand`](project.md#prepare-every-worktree), which runs before the lump config loads.
2. For each context: lump `setupFn`, then each command module `setup`.
3. Run the `workflow`.
4. Command module `teardown`, then lump `teardownFn`.
5. Marker `git add` + commit, unless the workflow returned `push: false` or threw. Next context, or push.
6. `postTeardownWorkspaceFn` / `Command`, then generated workspace teardown.

Teardown still runs if the workflow throws or returns `push: false`. That skips git for that context, the remaining contexts, and push. Teardown errors are logged and do not become the run failure. What that means for the branch: [How a run works](../start/run.md#when-a-context-is-not-pushed).

`lump-plan` does not run post-setup / post-teardown commands, and never calls the workflow.

**Shared** loads and runs on this checkout (no pre-flight). **Dedicated** locked-preflights the clone to the scan branch before load (allowlist), then pre-flights `baseBranch` for the run. Signatures: [types](types.md).

## `contextRunState`

One mutable object per context run, shared by `setupFn`, command modules, and `teardownFn`. The engine never clones it. A workflow keeps its own state in local variables; reach for `contextRunState` only to pass something from a `setupFn` or a command module.

| Stage | Convention |
| --- | --- |
| `setupFn` | Seed `{ contextRunState: { … } }`. |
| Command `setup` | Namespaced at `<commandName>Setup` (session ids). |

```ts config.ts
setupFn() {
  return { contextRunState: { attempt: 0 } }
}
```

## Discovery hooks

Covered with examples on [contexts](../author/contexts.md). Short gotchas:

- `getContextListFn` variable values must be strings.
- `contextMatchFn` merges rows that share `contextName`.
- `contextOptionsFn` runs only with a `contextListJson` path-template object.

## Custom commands

See [agents](../author/agents.md) for presets and a minimal module. Order of `setup`: lump `setupFn`, then each command `setup`. Teardown is the reverse. Git mutations stay under the git-common-dir lock; hooks run outside it.

## Failure modes worth knowing

| What happened | Result |
| --- | --- |
| Workflow returned `push: false` | No git for that context, no further contexts, no push. `reason: workflowNotPushed`. |
| Workflow threw | Same, with the error as the message. `reason: workflowThrew`. |
| Workflow ran past the lump `timeoutMillis` | The running call is stopped. No git for that context, no further contexts, no push. |
| Run aborted (Ctrl+C) | Same. `reason: aborted`. |
| `gitAddCommitFn` failed / empty string / throw | Hard fail, remaining contexts skipped. |
| Only workspace teardown failed | `workspaceTeardownFailed` unless an abort or commit failure was already recorded. |
| `git push` failed | Logged; not a hard fail. |

Ctrl+C on a manual `run`: first signal aborts, second force-exits. A worker mid-run refuses a graceful `stop` until you pass `--force` or wait for idle.
