# Requirements: Lean API (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `lean-api` · priority **24** · umbrella |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → **`lean-api`** → `lump-sessions` → `followup` (decided 2026-12-14: the worker re-architecture first) |
| **Decided** | 2026-12-05/07, grilled |
| **Packages** | `@lumpcode/core` (`RunLumpInput`, workflow input, context results), `@lumpcode/cli` (config load, `lump-plan`, local and project layers, worker telemetry, after `orchestration-rearch`), `cli-types` / `cli-utils` (`LumpJsConfig`, `defineConfig`, context helpers), `@lumpcode/recipes` (recipes and kit on the new fields), this repo's `.lumpcode/` (template and lumps) |

This file is the **canonical contract** for the tickets under `tickets/`. A ticket's own `requirements.md` says which part it delivers and how; it does not restate these types. `lump-sessions` (named sessions) and `followup` add the session and workspace lifetime rules on top of this contract.

## Problem statement and motivation

Once `remove-steps` lands, a lump is TypeScript and its work is one `workflow`. The config still carries about thirty fields shaped for JSON and for steps: four mutually exclusive ways to source contexts, `setupFn` / `teardownFn` and a mutable `contextRunState`, a `FilePath` alternative on every function field, agent settings hidden in an untyped `lumpVariables` bag, and an operator test switch (`skipCommitAndPush`) in the lump.

Lumpcode is a library first and a CLI second. Its surface should read as a few functions written in plain TypeScript, with the rest set once in a template.

A lump's work is three functions:

| Function | Role |
| --- | --- |
| `contexts` | Which units of work exist (this umbrella) |
| `workflow` | The work on one context (exists; this umbrella trims its input and result rules) |
| `followup` | What happens on the pushed branch until it is merged (umbrella `followup`) |

## Goals

1. One field sources contexts: a list or a function. The other ways become kit helpers.
2. Agent settings are typed and live in one place (`agent`), set once in the template.
3. `lumpVariables` holds only the author's own data, typed, and stays easy to override when reusing a lump.
4. No per-context lifecycle hooks: the workflow is plain code (`try/finally`, `once`).
5. `push` and `succeeded` concern only their own context, even with several contexts per branch.
6. Function fields take functions only.

## Non-goals

- `followup`, the session registry, and any change to workspace lifetime (umbrella `followup`). `postTeardownWorkspaceFn` / `postTeardownWorkspaceCommand` stay as they are here.
- A `defineLump` in the library. `defineLump` is the template convention (`.lumpcode/templates/<name>.ts`); the library function is `defineConfig`.
- Workspace preparation in the library. Copying `.env` files or `npm ci` is usage, written in the workflow (or the template's wrapper) with `once`.
- Moving `keepHistory`, `writeTranscripts`, `verbose` out of the lump config.
- A `branchFn` in the CLI config. It stays a core input; the CLI builds it.
- Compatibility adapters for removed fields. A removed field fails at load and in `lump-plan` with a message pointing to its replacement.

## The lump config after this umbrella

```ts
defineConfig({
  // work
  contexts,          // Context[] | ((input: ContextsInput) => MaybePromise<Context[]>)
  workflow,          // (input: WorkflowInput) => Promise<WorkflowResult | void>
  lumpVariables,     // the author's data, typed

  // infrastructure (usually the template)
  agent,             // { command, model, extraArgs, options }
  timeoutMillis,
  postTeardownWorkspaceFn, postTeardownWorkspaceCommand,   // unchanged here

  // scheduling and observability (unchanged)
  baseBranch, discoveryBranch, discoveryBranches, numberOfContextsPerBranch,
  maximumNumberOfConcurrentBranches, disabled, keepHistory, writeTranscripts, verbose,
})
```

### Removed fields

| Field | Replacement | Ticket |
| --- | --- | --- |
| `getContextListFn`, `contextMatchFn`, `contextListJson`, `contextOptionsFn` | `contexts` and the kit helpers `matchFiles`, `fromPathTemplate` | `contexts` |
| `command`, and the preset keys of `lumpVariables` (`model`, `extraArgs`, `agentPermissions`, `outputDetail`) | `agent` | `agent-config` |
| `setupFn`, `teardownFn`, `contextRunState` | Plain code in `workflow`; the result's `variables` as the context's trace | `remove-lifecycle-hooks` |
| `postSetupWorkspaceFn`, `postSetupWorkspaceCommand` | `once` in the workflow (usage, not library) | `workflow-once` |
| The `FilePath` form of every function field (`'./workflow.ts'`) | An `import` | `remove-file-path-fields` |
| `skipCommitAndPush` | `lumpcode run --no-push` and a local config setting | `no-push-option` |

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **`contexts`** is the single sourcing field: a literal `Context[]` or a function returning one. Named `contexts`, not `getContextListFn`. |
| 2 | The function gets `{ projectRoot, discoveryBranch, lumpVariables, files, trigger }` (`trigger` comes from `orchestration-rearch`, which lands first). **`files()` is lazy**: the repo walk (`getCodeBasePaths`) runs only when called, once per evaluation, cached. Today it runs before every call even when unused. |
| 3 | `contextMatchFn`, the path-template map and the JSON file become **kit helpers that return a `contexts` function** (`matchFiles(fn)`, `fromPathTemplate(map, { options })`). The engine has one sourcing path. `contextOptionsFn` disappears: options are an argument of the helper. |
| 4 | **`Context.variables` accepts any JSON-serializable value**, validated when `contexts` returns (the error names the context). The context **name** keeps `[A-Za-z0-9_-]+`: the `LUMP:` marker and the followup suffix parse it. |
| 5 | **Types flow from `contexts`.** `defineConfig` infers the context variables type and passes it to `workflow` (and later `followup`): `context.variables.FILE` is typed without annotation. Same for `lumpVariables`. |
| 6 | **`agent: { command, model, extraArgs, options }`.** The module side (`AgentCommandModule<Options>` and its input) is the backlog item `agent-command-module`; this decision is the config side. `command` is a preset tag or an imported command module. `options` is typed by the preset or module (`AgentCommandModule<Options>`); preset-specific keys (`permissions`, `outputDetail`) live there. Local and project config layers override `agent.command` (as they override `command` today). |
| 7 | **`lumpVariables` stays**, typed, for the author's data only. Reusing a lump with other values stays one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, testCommand: 'npm run test:unit' } }`. Agent settings never go there. |
| 8 | **`setupFn`, `teardownFn` and `contextRunState` are removed.** Every place that read `contextRunState` reads the workflow result's `variables` instead: `RunLumpOutput` drops `contextRunStateList` (`contextResults` carries `result.variables`), history entries store `variables`, command-module session state moves to the command module itself (and to the session registry in `followup`), worker telemetry (as `orchestration-rearch` left it) uses an internal CLI hook. |
| 9 | **`once(fn, key = 'default')` in `WorkflowInput`.** Memory: the current run of the branch, in process. The first call with a key runs `fn` and stores its value; later calls with that key (same or later context) return the stored value without running `fn`. A different callback (different source text) on a key already seen logs a warning naming the key. `fn` takes no argument (a plain closure). Same signature and warning as the followup `once`, which persists per branch. |
| 10 | **`postSetupWorkspace*` is removed with no library replacement.** Preparing a workspace is usage: the workflow (or the template's `defineLump` wrapper) calls `once(() => prepare())`. This repo's template and the scaffolds move their preparation there. |
| 11 | **`push` and `succeeded` concern only their context.** `push` decides git; `succeeded` reports. `push: false` on one context discards that context's changes (reset of the workspace to the previous context's commit), keeps it `toDo`, and the other contexts of the branch run and are pushed. A throw or an abort still stops the whole branch, as today. |
| 12 | **Function fields take functions only.** No module path strings. |
| 13 | **`skipCommitAndPush` leaves the lump config** for `lumpcode run --no-push` and a local config setting: it is an operator choice, not lump logic. A workflow that should not push returns `push: false`. |
| 14 | **`branchFn` stays a core input only.** The CLI builds it (`makeBranchFn`) and never exposes it. Docs that list it as a lump field are wrong (`DOCS/config/lump.md`). |

## Interfaces

### `contexts`

```ts
export interface Context<Variables extends JsonObject = JsonObject> {
  name: string;                      // [A-Za-z0-9_-]+
  variables: Variables;              // any JSON-serializable value
  options?: { priority?: number; dependsOnContexts?: string[] };
}

export interface ContextsInput<LV> {
  projectRoot: string;
  discoveryBranch: string;
  lumpVariables: LV;
  /** Repo walk, run on first call only, cached for this evaluation. */
  files(): Promise<CodeBasePath[]>;
}

export type Contexts<CV, LV> = Context<CV>[] | ((input: ContextsInput<LV>) => MaybePromise<Context<CV>[]>);
```

Kit helpers (exported from the `lumpcode` package root, through `cli-utils`):

```ts
contexts: matchFiles(({ path }) => path.endsWith('.ts') ? { name: slug(path), variables: { FILE: path } } : undefined)
contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }, { options: (context) => ({ priority: 1 }) })
contexts: async () => JSON.parse(await readFile('list.json', 'utf8'))
```

`matchFiles` keeps today's `contextMatchFn` merge rule (same name merges variables, later match wins).

### `WorkflowInput` and `WorkflowResult` after this umbrella

```ts
export interface WorkflowInput<CV, LV> {
  context: Context<CV>;
  lumpVariables: LV;
  projectRoot: string;
  workspacePath: string;
  signal: AbortSignal;
  agent: Agent;
  shell: Shell;
  log: (message: string) => void;
  once<T>(fn: () => Promise<T>, key?: string): Promise<T>;
}
// contextRunState is gone.

export interface WorkflowResult<RV extends JsonObject = JsonObject> {
  /** Default true. Reports only. */
  succeeded?: boolean;
  /** Default true. false: this context's changes are discarded, it stays toDo; the others go on. */
  push?: boolean;
  message?: string;
  /** JSON only. The context's trace: history, contextResults, and the followup input later. */
  variables?: RV;
}
```

| Returned | Effect on this context |
| --- | --- |
| `void`, or `succeeded: true, push: true` | Commit and push. `branchPushed`. |
| `succeeded: false, push: true` | Pushed anyway (work for a human to review); the PR helper opens a draft. |
| `push: false` | No commit, changes discarded, stays `toDo`. Other contexts on the branch go on. |
| A throw | `succeeded: false, push: false`, and the branch stops (no push), as today. |

### `agent`

```ts
agent?: {
  command?: string | AgentCommandModule<O>;   // preset tag or imported module
  model?: string;
  extraArgs?: string[];
  options?: O;                                // typed by the preset or module
}
```

The template merges with plain JavaScript: `agent: { ...TEMPLATE_AGENT, ...config.agent }`.

## Tickets

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `contexts` | 24 | — | Decisions 1–5 for contexts: the field, lazy `files()`, JSON variables, kit helpers, typing through `defineConfig` |
| `agent-config` | 24 | — | Decision 6: `agent`, typed `options`, presets and local / project layers |
| `lump-variables` | 25 | `agent-config` | Decision 7: typed author-only `lumpVariables` |
| `remove-lifecycle-hooks` | 25 | — | Decision 8 |
| `workflow-once` | 26 | `remove-lifecycle-hooks` | Decisions 9–10, and this repo's template and the scaffolds moved to `once` |
| `push-per-context` | 26 | — | Decision 11 |
| `remove-file-path-fields` | 26 | — | Decision 12 |
| `no-push-option` | 26 | — | Decision 13 |
| `docs` | 27 | every ticket above | Config reference, author guides, `llms.txt`, the lean-API section of "Migrate to 0.12", decision 14's doc fix |

## Acceptance criteria

- A lump config sets `contexts` and `workflow` and passes `lump-plan` with no other field.
- Every removed field fails at load and in `lump-plan` with one message naming its replacement.
- `files()` is not called (no repo walk) for a `contexts` function that does not use it; a test proves it.
- `context.variables` and `lumpVariables` are typed in `workflow` without annotation in a `defineConfig` call (type test).
- A branch of three contexts where the second returns `push: false` pushes the first and the third, and the second stays `toDo` (integration test).
- `once(() => …)` in a workflow runs once for a branch of three contexts; a different callback on the same key warns (integration test).
- This repo's template prepares its worktree through `once`, and every repo lump passes `lump-plan` and runs on the worker.
- Recipes and the kit use `contexts`, `agent` and the new `WorkflowInput`; no recipe reads `contextRunState`.

## Open questions

1. Exact kit helper names and their package (`matchFiles`, `fromPathTemplate`): decide in the `contexts` ticket.
2. Does `lump-plan --json` show `agent` resolved through the layers? Decide in `agent-config`.
3. The local config setting name for `--no-push`: decide in `no-push-option`.
