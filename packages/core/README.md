# @lumpcode/core

The core engine of Lumpcode, mainly exporting the `runLump` function.

`runLump` drives one **agent loop** over a context list in a single invocation. Each context is a unit of work: a file, a component and its test, a ticket, a package. Lumpcode scans your codebase, builds a list of contexts, filters out those already completed (each completed context is materialized as exactly one normalized commit on a remote branch), then runs your workflow on the rest, managing git branches and commits and tracking progress via normalized commit messages.

`runLump` is very configurable but comes with sensible default behaviors.

> **Important:** `@lumpcode/core` is the engine only and runs one agent loop per `runLump` call. For normal use, install the [`lumpcode`](https://www.npmjs.com/package/lumpcode) CLI (`npm i -g lumpcode`): it owns **lumps** (`.lumpcode/lumps/` configs, project bootstrap, the background worker, `lump-status`, `clean`) and runs campaigns for you. Use `@lumpcode/core` directly only if you are building your own tooling or scheduler around `runLump`.

## Installation

```bash
npm install @lumpcode/core
```

## Quick Start Example

```typescript
import { runLump, type AgentCommandFn } from "@lumpcode/core";

const claude: AgentCommandFn = ({ prompt, model = "claude-sonnet-4-6" }) => ({
  executable: "claude",
  args: ["-p", prompt, "--model", model],
});

const runResult = await runLump({
  projectRoot: "/path/to/a/copy/of/your/project",
  baseBranch: "main",

  async contexts({ files }) {
    return (await files())
      .filter(({ isDir, path }) => !isDir && path.endsWith(".ts"))
      .map(({ path }) => ({
        name: path.replaceAll("/", "_").replaceAll(".", "_"),
        variables: { FILE: path },
      }));
  },

  branchFn({ contextList }) {
    return `lump-rules-refactor/${contextList[0].name}`;
  },

  async workflow({ context, agent, shell }) {
    const session = await agent.session(claude);
    await session.prompt(`Refactor @${context.variables.FILE} following all project rules`);
    const tests = await shell("npm test");
    return tests.succeeded ? {} : { push: false, message: "Tests still red." };
  },
});

if (runResult.success) {
  // runResult.data.result: { branchName, contextNames, contextResults, finishResult }
  console.log("Done:", runResult.data.result);
} else {
  console.error("Failed:", runResult.data.message);
}
```

## Key Concepts

### Context

A `Context` represents one unit of work. It has a unique `name` (used to derive the normalized commit message used for tracking) and `variables` (a JSON object, values of any JSON type, read by your workflow; checked when `contexts` returns). Optional fields in `options` can influence processing order and define dependencies between contexts.

```typescript
interface Context<V extends JsonObject = JsonObject> {
  name: string; // [A-Za-z0-9_-]+
  variables: V;
  options?: {
    priority?: number;
    dependsOnContexts?: string[];
  };
}
```

- **`priority`**: Lower values are processed first. Defaults to `0`.
- **`dependsOnContexts`**: Context names that must be `finished` before this context is eligible. If any dependency is still `toDo` or `branchPushed`, the context is excluded from the current batch. Core resolves each entry marker commit with your `gitCommitMessageFn`. The [`lumpcode`](https://www.npmjs.com/package/lumpcode) CLI can wire **cross-lump** dependencies between lumps in the same project. See [CLI contexts](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/author/contexts.md#order-and-dependencies).

### CodeBasePath

One entry of the project's file tree (git's tracked and untracked files, ignored ones left out). A `contexts` function reads them through `files()` and maps them into contexts.

```typescript
interface CodeBasePath {
  isDir: boolean;
  path: string;
}
```

### Workflow, `prepare` and `finish`

One async function per context: `workflow({ context, agent, shell, git, log, prepareResult, workspacePath, projectRoot, lumpVariables, signal })`. Optional `prepare({ contexts, shell, log, workspacePath, projectRoot, lumpVariables, signal })` runs once per batch after workspace setup and returns `prepareResult` (any in-memory value) for every `workflow` and for `finish`; a throw stops the batch with `reason: 'prepareThrew'`. Optional `finish({ branch, contexts, prepareResult, failed, shell, log, workspacePath, projectRoot, lumpVariables, signal })` runs once in `finally` whenever `prepare` succeeded, with its own 5-minute default timeout (`finishTimeoutMillis`); throws/timeouts are logged and never fail the run, and any JSON return value is surfaced on `result.finishResult`. `agent.session(commandFn)` opens an agent session and `session.prompt(text, { model, extraArgs, options })` sends a prompt; each setting is taken from the call, else the session, and `options` layers per top-level key; `shell(command)` runs a command in the branch workspace. Neither `agent` nor `shell` throws on a failed call: both return `{ output, succeeded, exitCode, timedOut }`. The return value (`WorkflowResult<RV>`, where `RV` types `variables`) decides what happens to the context: nothing or `{}` commits it, `{ succeeded: false }` still commits it and records the failure, `{ push: false }` discards that context's changes (`gitDiscardFn`) and leaves it `toDo` while the next contexts go on, and a thrown error stops the batch without a push. The branch is pushed when at least one context was committed. Per-context state is a local variable in the workflow, cleanup a `try/finally`, and the returned `variables` the context's trace (on its workflow history entry and in `contextResults`). Without a host `createAgent`, pass an `AgentCommandFn` (or any `{ command }` object) to `agent.session()`. It receives an `AgentCommandInput`: `prompt`, `sessionId` (always set), `model`, `extraArgs`, `options` (`{}` when none is set), `context`, `lumpVariables`, `projectRoot`, `workspacePath`. Return `{ executable, args, env? }`, or nothing to skip the call; string tags such as `claude-code` are resolved by the CLI.

## Basic Parameters

**Required**

#### `projectRoot`

**Type:** `string`

Absolute path to the root of the project Lumpcode will operate on. `files()` lists this tree's `CodeBasePath` entries.

We recommend pointing `projectRoot` to a **separate copy** of your project rather than the directory you are manually working in, so that Lumpcode's git operations don't interfere with your own work. Where prompts and git commands actually run is determined by [`setupWorkspaceFn`](#setupworkspacefn) (see `workspacePath` there). The [`lumpcode`](https://www.npmjs.com/package/lumpcode) CLI handles this isolated copy for you.

#### `baseBranch`

**Type:** `string`

The base git branch to branch off from (e.g. `"main"`, `"dev"`). Lumpcode checks out this branch before creating work branches.

#### `contexts`

**Type:** `Contexts` (`Context[] | ContextsFn`)

```typescript
type ContextsFn = (input: {
  projectRoot: string;
  discoveryBranch: string;
  lumpVariables: LumpVariables;
  trigger: 'cron' | 'run';
  files: () => Promise<CodeBasePath[]>;
}) => MaybePromise<Context[]>;
```

The units of work: a literal list, or a function returning one. `files()` walks the project on its first call only and caches the result, so a function that does not call it never scans the repo. This is where you filter for specific file types, group files, or read any source you need.

#### `discoveryBranch`

**Type:** `string` -- **Default:** `baseBranch`

The branch the contexts are sourced for, passed to `contexts` as `discoveryBranch`.

#### `branchFn`

**Type:** `BranchFn`

```typescript
type BranchFn = (params: {
  contextList: Context[];
  lumpVariables: LumpVariables;
}) => MaybePromise<string>;
```

Generates the git branch name for a batch of contexts. Called once per branch.

#### `workflow`

**Type:** `WorkflowFn`

Required. The function to run for each context. See [Workflow, `prepare` and `finish`](#workflow-prepare-and-finish).

**Optional**

#### `prepare` and `finish`

**Type:** `PrepareFn` / `FinishFn`

`prepare` runs once per batch before the first workflow; `finish` runs once per batch after the push. See [Workflow, `prepare` and `finish`](#workflow-prepare-and-finish).

#### `timeoutMillis`

**Type:** `number` -- **Default:** `7200000` (2 hours)

Limit for the whole workflow of one context, and for `prepare`.

#### `finishTimeoutMillis`

**Type:** `number` -- **Default:** `300000` (5 minutes)

Limit for `finish`. A `finish` that runs past it is logged and never fails the run.

#### `numberOfContextsPerBranch`

**Type:** `number` -- **Default:** `1`

How many contexts to include in a single branch. For example, `1` means each context gets its own branch; `5` groups up to five contexts per branch.

#### `logger`

**Type:** `Logger` -- **Default:** `createConsoleLogger({})` when omitted

Optional operational logger. CLI callers should pass an explicit logger from `createCliLogger` (after OR-merging lump `verbose` with `--verbose`). Library callers omit it for quiet defaults (info/warn/error only, no verbose detail).

See [Logging](#logging) below.

#### `signal`

**Type:** `AbortSignal` -- **Default:** none

When aborted, the engine kills the in-flight command process tree, stops the workflow, and returns `reason: 'aborted'`. The workflow `timeoutMillis` expiry also terminates the process tree.

#### `getKeepHistoryFilePathFn`

**Type:** `(context: Context) => string | undefined` -- **Default:** `() => undefined`

When this function returns a non-empty path for a context, the engine appends one YAML mapping per workflow call to that file. The file is a YAML sequence (array); each element is a `HistoryEntry` (`kind: 'prompt' | 'shell' | 'workflow'`, `label`, `commandResult`, `commandSucceeded`, `context`, `prompt`, `lumpVariables`, `projectRoot`; prompt entries add `command`, `sessionId` and the call's resolved `model`, `extraArgs`, `options` when set; the workflow entry adds `variables`). Multi-line `prompt` and `commandResult` values are stored as literal block scalars. Parent directories are created with `mkdir(..., { recursive: true })` before the initial `[]` write. Paths must use a `.yaml` or `.yml` extension.

The Lumpcode CLI sets this from lump config **`keepHistory: true`**, writing to `.lumpcode/lumps/<lumpName>/history/<contextName>.yaml`. Library callers can supply a custom function for other paths or naming.

## Advanced Parameters

All advanced parameters are optional and have sensible defaults. Override them when you need custom lifecycle hooks, git behavior, or workspace management.

### `lumpVariables`

**Type:** `Record<string, unknown>` -- **Default:** `{}`

Custom variables that are passed through to every callback (`contexts`, `branchFn`, `workflow`, the agent command, etc.). Use this to share configuration across all stages without relying on closures.

### `gitCommitMessageFn`

**Type:** `GitCommitMessageFn` -- **Default:** ``LUMP:${context.name}``

```typescript
type GitCommitMessageFn = (input: {
  context: Context;
  lumpVariables: LumpVariables;
  baseBranch: string;
}) => string;
```

Maps a context to its normalized git commit message. **The returned message must be unique per context** -- it is the source of truth used to track whether a context has already been processed (see [Context Tracking with Git Commits](#context-tracking-with-git-commits)).

### `gitAddCommitFn`

**Type:** `GitAddCommitFn` -- **Default:** ``git add . && git commit --allow-empty -m <commitMessage>``

Per-context add+commit. Receives `{ baseBranch, branchName, workspacePath, context, commitMessage }` (no `contextList`) and returns a `Success` / `Failure` result:

| Return | Behavior |
| --- | --- |
| `success(string)` | Core runs that shell string with `cwd: workspacePath` |
| `success(null \| undefined)` | No-op (injector already did the work, or intentional skip) |
| `success('')` / `failure(msg)` / throw | Hard-fail the run with `reason: 'gitAddCommitFailed'` |

Invoked **once per context** after the workflow, producing exactly one commit per context on the work branch.

### `gitPushFn`

**Type:** `GitPushFn` -- **Default:** ``git push origin <branchName>``

Once-per-branch push after the per-context commits; skipped when every context returned `push: false`. Same Success / Failure payload rules as `gitAddCommitFn`: a failure fails the run with `reason: 'gitPushFailed'` after the workspace teardown.

### `gitDiscardFn`

**Type:** `GitDiscardFn` -- **Default:** ``git reset --hard <headBeforeContext> && git clean -fd``

Runs for a context that returned `push: false`, where its commit would run, to bring the workspace back to where it was before that context's workflow. Receives `{ baseBranch, branchName, workspacePath, context, headBeforeContext? }` and returns the same Success / Failure payloads as `gitAddCommitFn`. A failure stops the branch without a push (`reason: 'gitDiscardFailed'`). `git clean -fd` keeps ignored files (`node_modules`, `.env`, ignored artifacts built by `prepare`).

### `setupWorkspaceFn`

**Type:** `SetupWorkspaceFn` -- **Default:** checkout-based setup

Prepares the workspace before prompt execution. It returns an object with two fields:

- `command` — the shell command to run (e.g. checkout the base branch, fetch, create the work branch).
- `workspacePath` — the directory where all subsequent operations (prompt execution, git add/commit/push) will take place. The default implementation returns `'.'`, so those commands run with `cwd: '.'` (the **host process's current working directory**). If your process's cwd is not `projectRoot`, pass an absolute path (e.g. `projectRoot` or a worktree path) so behavior is unambiguous.

> **Where commands run:** `setupWorkspaceFn` is the only function whose returned `command` runs at `projectRoot`. All other function parameters that return commands (`gitAddCommitFn`, `gitDiscardFn`, `gitPushFn`, `commandFn`, `teardownWorkspaceFn`) execute their commands at `workspacePath`.

The default implementation command checks out the base branch, fetches, pulls, deletes and re-creates the work branch (with `cwd: projectRoot` for this setup command only):

```bash
git switch <baseBranch>;
git reset --hard origin/<baseBranch>;
git fetch --all;
git pull origin <baseBranch>;
git branch -D <branchName>;
git switch -c <branchName>;
```

An alternative **git-worktree-based** implementation is exported as `defaultSetupWorkspaceFnWithWorktree` for parallel workspace isolation.

### `teardownWorkspaceFn`

**Type:** `TeardownWorkspaceFn` -- **Default:** `git switch <baseBranch>`

Cleans up the workspace after all contexts on a branch are done. The default switches back to the base branch only. A worktree variant is exported as `defaultTeardownWorkspaceFnWithWorktree`.

## Logging

Operational runtime output uses a small shared **`Logger`** type exported from `@lumpcode/core`:

```typescript
type Logger = {
  error: (message: string) => void;
  warn: (message: string) => void;
  info: (message: string) => void;
  verbose: (message: string) => void;
  child: (prefix: string) => Logger;
};
```

- **`createConsoleLogger({ verbose?, json?, prefix? })`**: console-backed implementation (`error` always prints; `verbose` gated by `verbose`; when `json: true`, non-error levels are suppressed).
- **`formatExecFailureMessage({ label, failure })`**: user-facing shell/git failure strings.

Pass **`logger`** on `RunLumpInput`. When omitted, the engine uses `createConsoleLogger({})` (operational errors/warnings/progress only; no verbose detail unless the logger you pass enables it).

## Return Value

`runLump` returns a `Promise` that resolves to a discriminated union:

```typescript
Promise<
  | Success<{
      result: {
        branchName: string;
        contextNames: string[];
        contextResults?: ContextResult[];
        finishResult?: JsonValue; // what `finish` returned
      };
    }>
  | Failure<RunLumpFailureData>
>
```

Check the `success` field to discriminate:

```typescript
const result = await runLump({ ... });

if (result.success) {
  const { branchName, contextNames, contextResults, finishResult } = result.data.result;
} else {
  console.error(result.data.message);
}
```

`RunLumpFailureData` is `{ message, reason?, contextResults? }`, with `reason` one of `'aborted' | 'prepareThrew' | 'workflowThrew' | 'gitAddCommitFailed' | 'gitDiscardFailed' | 'gitPushFailed' | 'workspaceTeardownFailed'`.
A context that returns `push: false` is not a failure: `gitDiscardFn` (default `git reset --hard <commit the context started from> && git clean -fd`) discards its changes, commits the workflow made included, and the next context runs; the branch is pushed when at least one context was committed.

## Context Tracking with Git Commits

Lumpcode uses normalized git commit messages to record which contexts have already been processed. Each completed context contributes **exactly one commit** whose message contains the string returned by `gitCommitMessageFn({ context, ... })` (written as the subject; still matched if squash moves it into the body). On every subsequent call to `runLump`, contexts whose marker is already present on a remote branch are skipped so the run only works on what remains. This lets you call `runLump` repeatedly (e.g. in a cron job) and each invocation picks up where the previous one left off, progressively working through the full context list without ever re-processing a context.

> If you'd rather not wire up your own scheduler, the [`lumpcode`](https://www.npmjs.com/package/lumpcode) CLI ships a worker (`lumpcode start`) that runs lumps on the schedules of committed groups, with concurrent-branch limits and per-lump enable/disable already wired in.

### Commit message naming

By default, a context named `my_component_ts` produces a commit with the subject:

```
LUMP:my_component_ts
```

You can customize this via the [`gitCommitMessageFn`](#gitcommitmessagefn) parameter. The returned string **must be unique per context** -- it is the only thing tying the commit back to its context. Status matches that string anywhere in the full commit message, as long as it is not a prefix of a longer `[A-Za-z0-9_-]*` token (`foo` does not match `foo-bar`).

### Context statuses

CLI users: marker format is `LUMP: <lumpName> - <contextName>` — see [How a run works](https://github.com/lumpcode/lumpcode/blob/main/packages/apps/cli/DOCS/start/run.md#where-done-lives).

When filtering contexts, Lumpcode resolves each context's normalized commit message to one of three statuses:


| Status         | Meaning                                                                                              | Effect                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `toDo`         | No commit with the context's normalized message exists on any remote ref.                            | Will be processed (unless blocked by `dependsOnContexts`). |
| `branchPushed` | A commit with the context's normalized message exists on a remote branch other than the base branch. | Skipped.                                                   |
| `finished`     | A commit with the context's normalized message is reachable from `origin/<baseBranch>`.              | Skipped.                                                   |


A context with `dependsOnContexts` is only eligible when **all** of its listed dependencies have the `finished` status. This means the dependency's commit must be reachable from the remote base branch. Contexts stuck at `branchPushed` do not satisfy the dependency.

### Useful git commands for context tracking

**List all lump commits across remote branches:**

```bash
git fetch --all
git log --remotes=origin -F --grep="LUMP:" --format='%H %s'
```

**Check if a specific context has been processed (any remote ref):**

```bash
git log --remotes=origin -F --grep="LUMP:my_component_ts" --format='%H'
```

(`-F` makes `--grep` a literal string match.)

**Check if a context is `finished`** (commit is reachable from the remote base branch):

```bash
hash="$(git log --remotes=origin -F --grep='LUMP:my_component_ts' --format='%H' -n 1)"
git merge-base --is-ancestor "$hash" origin/main && echo "finished" || echo "not finished"
```

**Check which remote branches contain a context's commit** (`branchPushed` state):

```bash
git branch -r --contains "$(git log --remotes=origin -F --grep='LUMP:my_component_ts' --format='%H' -n 1)" --format='%(refname:short)'
```

**Reset a single context** by re-creating an empty marker commit on the remote base branch (so it counts as `finished`):

```bash
git commit --allow-empty -m "LUMP:my_component_ts"
git push origin main
```

To genuinely re-process a context, delete the work branch holding its commit (after which the commit becomes unreachable from any remote ref and the context flips back to `toDo`):

```bash
git push --delete origin <branch-containing-the-commit>
```

## How It Works

```mermaid
flowchart TD
    Start["runLump()"] --> GetContexts["contexts (files() scans the tree on first call)"]
    GetContexts --> FilterDone["Filter already-done contexts via git log --grep on remotes"]
    FilterDone --> FilterDeps["Filter out contexts with unfinished dependsOnContexts"]
    FilterDeps --> SortPriority["Sort by options.priority"]
    SortPriority --> SliceContexts["Slice to numberOfContextsPerBranch"]
    SliceContexts --> SetupWorkspace["setupWorkspaceFn()"]
    SetupWorkspace --> Prepare["prepare() (optional)"]
    Prepare --> LoopStart{"For each context"}
    LoopStart --> ExecPrompts["workflow()"]
    ExecPrompts -->|"push: false"| Discard["gitDiscardFn"]
    ExecPrompts --> AddCommit["gitAddCommitFn (commitMessage from gitCommitMessageFn)"]
    Discard --> LoopCheck
    AddCommit --> LoopCheck{"More contexts?"}
    LoopCheck -->|Yes| LoopStart
    LoopCheck -->|No| Push["gitPushFn (when a context was committed)"]
    Push --> Finish["finish() (optional, in finally)"]
    Finish --> TeardownWorkspace["teardownWorkspaceFn()"]
    TeardownWorkspace --> Done["Return Success or Failure"]
```

## Related packages

| Package | npm | Role |
| ------- | --- | ---- |
| `lumpcode` | [npm](https://www.npmjs.com/package/lumpcode) | The install (`npm i -g lumpcode`): the `lumpcode` CLI plus the authoring library (`defineConfig`, kit, recipes) imported `from 'lumpcode'` |
| `@lumpcode/cli` | [npm](https://www.npmjs.com/package/@lumpcode/cli) | The CLI implementation behind `lumpcode`: project setup, run, worker, status |
| `@lumpcode/recipes` | [npm](https://www.npmjs.com/package/@lumpcode/recipes) | Recipes and kit helpers, re-exported by `lumpcode` |


