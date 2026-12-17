# Requirements: Lean API (umbrella)

| Field | Value |
| --- | --- |
| **Backlog** | `lean-api` · priority **24** · umbrella |
| **Order** | `remove-steps` → `agent-command-module` → `orchestration-rearch` → **`lean-api`** → `lump-sessions` → `followup` (decided 2026-12-14: the worker re-architecture first) |
| **Decided** | 2026-12-05/07, grilled; 2026-12-17 regrilled after `orchestration-rearch` (decisions 2, 8 to 11, 13, 15 to 19) |
| **Packages** | `@lumpcode/core` (`RunLumpInput`, workflow input, context results), `@lumpcode/cli` (config load, `lump-plan`, local and project layers, the shared-mode review prompt, the worker code from `orchestration-rearch`), `cli-types` / `cli-utils` (`LumpJsConfig`, `defineConfig`, context helpers), `@lumpcode/recipes` (recipes and kit on the new fields), this repo's `.lumpcode/` (template and lumps) |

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
- A workspace preparation hook in the library (decision 10).
- Moving `keepHistory`, `writeTranscripts`, `verbose` out of the lump config.
- A `branchFn` in the CLI config. It stays a core input; the CLI builds it.
- Compatibility adapters for removed fields (decision 15).
- A `--no-push` run option (parked: `keep/run-parameters`).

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
| `getContextListFn`, `contextMatchFn`, `contextListJson`, `contextOptionsFn` | `contexts` and the kit helpers `matchFiles`, `fromPathTemplate` | `contexts-migrate` |
| `command`, and the preset keys of `lumpVariables` (`model`, `extraArgs`, `agentPermissions`, `outputDetail`) | `agent` | `agent-config` |
| `setupFn`, `teardownFn`, `contextRunState` | Plain code in `workflow`; the result's `variables` as the context's trace | `remove-lifecycle-hooks` |
| A command module's `setup` and `teardown` exports | `createSession` (`agent-command-module`); session deletion is `lump-sessions`' `deleteSession` | `remove-lifecycle-hooks` |
| `postSetupWorkspaceFn`, `postSetupWorkspaceCommand` (and `PostSetupWorkspaceFnInput.workspaceStrategy`, the `WorkspaceStrategy` type) | `once` in the workflow (usage, not library) | `workflow-once` |
| The `FilePath` form of every function field (`'./workflow.ts'`) | An `import` | `removed-fields` |
| `skipCommitAndPush` | `return { push: false }` from the workflow (`mode: "shared"` to try a lump on a laptop) | `removed-fields` |
| `steps`, `prompt`, `registerCommands` (`remove-steps`; a warning until now) | `workflow` | `removed-fields` |

## Key decisions

| # | Decision |
| --- | --- |
| 1 | **`contexts`** is the single sourcing field: a literal `Context[]` or a function returning one. Named `contexts`, not `getContextListFn`. |
| 2 | The function gets `{ projectRoot, discoveryBranch, lumpVariables, files, trigger }` (`trigger` comes from `orchestration-rearch`, which lands first). **`files()` is lazy**: the repo walk (`getCodeBasePaths`) runs only when called, once per evaluation, cached. `projectRoot` is the tree the config was loaded from: the discovery slot when planning, the execution worktree (before the switch to `lump/…`) when executing (`orchestration-rearch` 5d). |
| 3 | `contextMatchFn`, the path-template map and the JSON file become **kit helpers that return a `contexts` function** (`matchFiles(fn)`, `fromPathTemplate(map, { options })`). The engine has one sourcing path. `contextOptionsFn` disappears: options are an argument of the helper. |
| 4 | **`Context.variables` is a JSON object whose values can be any JSON value** (not only strings), validated when `contexts` returns (the error names the context). The context **name** keeps `[A-Za-z0-9_-]+`: the `LUMP:` marker and the followup suffix parse it. |
| 5 | **Types flow from `contexts`.** `defineConfig` infers the context variables type and passes it to `workflow` (and later `followup`): `context.variables.FILE` is typed without annotation. Same for `lumpVariables`. TypeScript infers in source order: an inline `contexts` function must come before `workflow` (a literal list, a named function or a kit helper has no such limit). The library adds no workaround; scaffolds, the template and the docs write `contexts` first. |
| 6 | **`agent: { command, model, extraArgs, options }`.** The module side (`AgentCommandModule<Options>` and its input) is the backlog item `agent-command-module`; this decision is the config side. `command` is a preset tag or an imported command module, nothing else (no file path, no bare function). `options` is typed by the preset or module and holds preset-specific keys (`permissions`, `outputDetail`). Local and project config fill in `agent.command` when the lump leaves it out (lump, then local, then project), as they fill in `command` today. `lump-plan --json` shows `agent` resolved through those layers. Typing the options of the default `agent.prompt()` from the lump's `agent` is the last ticket, `agent-prompt-options`. |
| 7 | **`lumpVariables` stays**, typed, for the author's data only. Reusing a lump with other values stays one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, testCommand: 'npm run test:unit' } }`. Agent settings never go there. |
| 8 | **`setupFn`, `teardownFn` and `contextRunState` are removed.** Every place that read `contextRunState` reads the workflow result's `variables` instead: `RunLumpOutput` drops `contextRunStateList` (`contextResults` carries `result.variables`), history entries store `variables`. Worker telemetry needs nothing: `orchestration-rearch` deleted it. |
| 9 | **`once(fn, key = 'default')` in `WorkflowInput`.** Memory: the current batch of the branch (one LumpExecution), in process. The first call with a key, usually in the first context of the batch, runs `fn` and stores its value; later calls with that key (same or later context) return the stored value without running `fn`. The value can be anything (a handle, a client, a started server): it is never persisted. A different callback (different source text) on a key already seen logs a warning naming the key. `fn` takes no argument (a plain closure). The followup `once` is decided in `followup`, not here. |
| 10 | **`postSetupWorkspace*` is removed; `once` in the workflow replaces it.** Lump-specific preparation is usage: the workflow (or the template's `defineLump` wrapper) calls `once(() => prepare())`, at the hook's place in the timeline (after `contexts`, before the work on the first context). `envFiles` and `refreshCommand` (project config, `orchestration-rearch`) reproduce the main worktree's setup on any worktree, discovery slots included: whatever the config, its imports and `contexts` need at load time comes from them, never from `once`. `contexts` is not a place for setup: it runs in shared discovery slots, before the switch, and must stay a deterministic read. This repo's template and the scaffolds have no preparation left to move. |
| 11 | **`push` and `succeeded` concern only their context.** `push` decides git; `succeeded` reports. A throw or an abort still stops the whole branch, as today. **Dedicated** (worker): `push: false` resets the workspace to the previous context's commit (`git reset --hard`, then `git clean -fd` without `-x`, so ignored files such as `envFiles`, `node_modules` and what `once` built survive) and keeps the context `toDo`; the other contexts of the branch run and are pushed. **Shared** (laptop): `push` is ignored and nothing is ever reset on the developer's tree; every context of the batch runs, then the review prompt (commit only, `[c]` / `[e]`, unchanged) decides for the batch. Before the prompt, one line per context: its name and the `message` its workflow returned, if any. `push` defaults to `true`. A batch where every context returns `push: false` pushes nothing and is not a failure. `openPrPostTeardown` titles the PR with the pushed contexts; its body lists every context's `message` when present and ends with a "Not pushed (still toDo)" section. |
| 12 | **Function fields take functions only.** No module path strings. |
| 13 | **`skipCommitAndPush` is removed, with no run option or setting to replace it.** It was a lump-wide "never publish" switch (`qol/completed/skip-commit-and-push`); after decision 11 a workflow returns `push: false` for the same effect, per context. Trying a lump without publishing is shared mode. |
| 14 | **`branchFn` stays a core input only.** The CLI builds it (`makeBranchFn`) and never exposes it. Docs that list it as a lump field are wrong (`DOCS/config/lump.md`). |
| 15 | **In 0.12.x, a removed lump field still present fails the load** (`lump-plan`, `run`, the worker), with one message listing every removed field found and its replacement. One list (`REMOVED_IN_0_12`) in `validateLumpJsConfigFields`, covering the table above. It is a migration safeguard: a later version (decided at release) deletes it, and removed fields then load like any unknown field. Unknown fields (`toto`) never fail; keys of `lumpVariables` are the author's and never checked (Lumpcode only stops reading `model`, `extraArgs`, `agentPermissions`, `outputDetail` there). The local config's `workspaceStrategy` stays a warning. When `contexts` is missing, the error names the old sourcing field it finds. |
| 16 | **A command module's `setup` and `teardown` are removed** with the lump's `setupFn` / `teardownFn`: their type was the lump's `SetupFn`, every built-in `setup` duplicates its `createSession`, and every built-in `teardown` is empty. `createSession` alone creates sessions, the default `agent.prompt()` session included; deleting sessions is `lump-sessions`' `deleteSession`. In 0.12.x the command module loader rejects a module that still exports them, naming `createSession`. This finishes what `agent-command-module` left to lean-api. The rule has no exception for presets: decision 17 keeps installed presets current. |
| 17 | **Installed presets are per CLI version** (`preset-version-sync`). Shipped presets are copied to `~/.lumpcode/commands/presets/<cliVersion>/`, and each CLI reads only its own folder. `ensurePresetCommandsInstalled`, called on every config load, installs the folder when it is missing, so an upgrade with `--ignore-scripts` or `CI=true` (no postinstall) still gets its presets, and two installed versions on one machine (a global 0.11 and a 0.12 dev build) never overwrite each other. The 0.11 root `presets/` folder is left alone. `reset-presets` rewrites the current version's folder. Old version folders are not pruned (a few KB each). |

## Interfaces

### `contexts`

```ts
export interface Context<Variables extends JsonObject = JsonObject> {
  name: string;                      // [A-Za-z0-9_-]+
  variables: Variables;              // a JSON object; values can be any JSON value
  options?: { priority?: number; dependsOnContexts?: string[] };
}

export interface ContextsInput<LV> {
  /** The tree the config was loaded from (discovery slot or execution worktree). */
  projectRoot: string;
  discoveryBranch: string;
  lumpVariables: LV;
  trigger: LumpTrigger;              // 'cron' | 'run', from orchestration-rearch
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
export interface WorkflowInput<LV, CV> {
  context: Context<CV>;
  lumpVariables: LV;
  projectRoot: string;
  workspacePath: string;
  signal: AbortSignal;
  agent: Agent;
  shell: Shell;
  log: (message: string) => void;
  once<T>(fn: () => MaybePromise<T>, key?: string): Promise<T>;   // any T, in memory for the batch
}
// contextRunState is gone.

export interface WorkflowResult<RV extends JsonObject = JsonObject> {
  /** Default true. Reports only. */
  succeeded?: boolean;
  /** Default true. Dedicated: false discards this context's changes, it stays toDo; the others go on. Ignored in shared mode. */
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
| `push: false` | Dedicated: no commit, changes discarded, stays `toDo`; other contexts on the branch go on. Shared: ignored. |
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

The tickets form one chain: almost all of them edit `jsConfigToRunLumpInput`, `LumpJsConfig`, `validateLumpJsConfigFields`, `runContextList` or `createCliAgent`, so each lands on the code the previous one left. Build and tests pass at the end of each ticket, and every repo lump keeps running.

| Ticket | Priority | Depends on | Delivers |
| --- | --- | --- | --- |
| `preset-version-sync` | 23 | — | Decision 17 |
| `removed-fields` | 24 | `preset-version-sync` | Decisions 12, 13 and 15: the `REMOVED_IN_0_12` list and its error (the later tickets add their fields to it), no `FilePath` forms, `skipCommitAndPush` removed, `steps` / `prompt` / `registerCommands` from warning to error |
| `remove-lifecycle-hooks` | 25 | `removed-fields` | Decisions 8 and 16 |
| `workflow-once` | 26 | `remove-lifecycle-hooks` | Decisions 9 and 10 |
| `contexts` | 27 | `workflow-once` | Decisions 1 to 5 and 7, expand: the field, lazy `files()`, JSON variables, kit helpers, `defineConfig` inference of context variables and `lumpVariables`, the spread test; the old sourcing fields still work, turned into `contexts` inside the CLI |
| `contexts-migrate` | 28 | `contexts` | Contract: recipes, scaffolds, this repo's lumps and template move to `contexts`; the old fields, their types and that internal conversion are deleted |
| `agent-config` | 29 | `contexts-migrate` | Decisions 6 and 7: `agent`, typed `options`, presets and local / project layers, `lump-plan` shows the resolved agent, the `*PresetLumpVariables` types deleted |
| `push-per-context` | 30 | `agent-config` | Decision 11 |
| `agent-prompt-options` | 31 | `push-per-context` | Decision 6's last part: the default `agent.prompt()` options typed by the lump's `agent` |
| `docs` | 32 | `agent-prompt-options` | Config reference, author guides, `llms.txt`, the published skill, the lean-API section of "Migrate to 0.12", decision 14's doc fix |

## Acceptance criteria

- A lump config sets `contexts` and `workflow` and passes `lump-plan` with no other field.
- A lump with removed fields fails the load (`lump-plan`, `run`) with one message listing each of them and its replacement; a lump with an unknown field (`toto`) or with `model` in `lumpVariables` loads.
- `files()` is not called (no repo walk) for a `contexts` function that does not use it; a test proves it.
- `context.variables` and `lumpVariables` are typed in `workflow` without annotation in a `defineConfig` call (type test).
- On a worker, a branch of three contexts where the second returns `push: false` pushes the first and the third, and the second stays `toDo` (integration test). In shared mode, the same lump runs the three, resets nothing, and the prompt lists each context with its `message` (test).
- A batch where every context returns `push: false` ends without push and without failure (test).
- After an upgrade without postinstall, the first config load installs the new version's presets, and an older CLI's presets folder is untouched (test).
- `once(() => …)` in a workflow runs once for a branch of three contexts; a different callback on the same key warns (integration test).
- No repo lump, recipe or scaffold uses `postSetupWorkspace*`; every repo lump passes `lump-plan` and runs on the worker with `envFiles` and `refreshCommand` only.
- No built-in preset exports `setup` or `teardown`; `agent.prompt()` gets its default session from `createSession` (test).
- Recipes and the kit use `contexts`, `agent` and the new `WorkflowInput`; no recipe reads `contextRunState`.
