# Types

Workflow, hook, and config shapes for `config.ts`. Each `*Fn` field is an inline function in JS/TS, or a path to a module whose default export matches.

`Maybe<T>` is `T | null | undefined`. `MaybePromise<T>` is `T | Promise<T>`. Paths in `*Fn` fields are relative to the lump folder. Prefer `defineConfig` from `lumpcode`. Refine bags with `defineConfig<V, RV>`: `V` types `lumpVariables`, `RV` the workflow result's `variables`.

## Data

```ts context.ts
interface Context {
  name: string // ^[a-zA-Z0-9_-]+$, unique, no /
  variables: Record<string, string | number | boolean>
  options?: { priority?: number; dependsOnContexts?: string[] }
}

interface CodeBasePath {
  isDir: boolean
  path: string // / separators, project-relative
}

type ContextRunState = Record<string, unknown>
type ContextStatus = 'toDo' | 'branchPushed' | 'finished'

interface ContextStatusRecordItem {
  status: ContextStatus
  contextName: string
  branchName: string
  commitMessage: string
}
```

`dependsOnContexts`: same-lump `name`, or `otherLump/contextName`. Must be **finished**.

## Discovery

```ts discovery.ts
type GetContextListFn<V = LumpVariables> = (params: {
  codeBasePaths: CodeBasePath[]
  lumpVariables: V
  discoveryBranch: string
}) => MaybePromise<Context[]>

type ContextMatchFn<V = LumpVariables> = (params: {
  codeBasePath: CodeBasePath
  codeBasePaths: CodeBasePath[]
  lumpVariables: V
}) => MaybePromise<Maybe<{
  contextName: string
  filePathVariableName: string
  moreContextVariables?: Record<string, string>
  contextOptions?: Context['options']
}>>

type ContextOptionsFn = (
  contextWithoutOptions: Omit<Context, 'options'>,
) => MaybePromise<Maybe<Context['options']>>
```

`contextMatchFn`: same `contextName` **merges**. `contextOptionsFn` only with a `contextListJson` path-template object.

## Workflow

```ts workflow.ts
type WorkflowFn<V = LumpVariables, RV extends JsonObject = JsonObject> = (
  input: WorkflowInput<V>,
) => Promise<WorkflowResult<RV> | void>

interface WorkflowInput<V = LumpVariables> {
  context: Context
  lumpVariables: V
  contextRunState: ContextRunState
  projectRoot: string
  workspacePath: string // the branch workspace
  signal: AbortSignal // read-only; aborts on stop or timeout
  agent: Agent
  shell: Shell
  log: (message: string) => void // run log and transcript
}

interface WorkflowResult<RV extends JsonObject = JsonObject> {
  succeeded?: boolean // default true; false still pushes, marked failing
  push?: boolean // default true; false: no commit, no push, context stays toDo
  message?: string
  variables?: RV // stored in the context's history
}

interface Agent {
  // a module or command function types Options; a tag gives JsonObject unless you pass one
  session<Options>(options?: SessionOptions<Options> & { command?: AgentCommand }): Promise<AgentSession<Options>>
  session<Options>(command: AgentCommand, options?: SessionOptions<Options>): Promise<AgentSession<Options>>
  prompt(text: string, options?: PromptOptions): Promise<AgentResult> // default command, default session
}

interface AgentSession<Options extends JsonObject = JsonObject> {
  readonly command: string // preset tag, or the command function's commandName
  readonly sessionId: string
  prompt(text: string, options?: PromptOptions<Options>): Promise<AgentResult>
}

type AgentCommand = string | AgentCommandModule | AgentCommandFn // a tag, a module, or its command

interface PromptOptions<Options extends JsonObject = JsonObject> {
  model?: string // overrides the session's, then lumpVariables.model
  extraArgs?: string[] // overrides the session's, then lumpVariables.extraArgs
  options?: Partial<Options> // per top-level key, e.g. { permissions, outputDetail } for a preset
  timeoutMillis?: number // this call only
  label?: string // transcript and history; default: first prompt line
}

interface SessionOptions<Options extends JsonObject = JsonObject> extends PromptOptions<Options> {
  sessionId?: string // reuse a session of the same command
}

interface AgentResult {
  output: string
  succeeded: boolean
  exitCode: number | null
  timedOut: boolean
}

interface Shell {
  (command: string | CommandDescriptor, options?: ShellOptions): Promise<ShellResult>
}

interface ShellOptions {
  cwd?: string // default: workspacePath
  env?: Record<string, string> // merged over process.env
  timeoutMillis?: number // this call only
  label?: string // default: the command text
}

interface ShellResult {
  output: string // stdout and stderr together
  succeeded: boolean // exit 0 and not timed out
  exitCode: number | null // null on timeout or signal
  timedOut: boolean
}

type CommandDescriptor = { executable: string; args: string[]; env?: Record<string, string> }
type JsonObject = { [key: string]: JsonValue } // JsonValue: string, number, boolean, null, arrays, objects
```

Options layer: the lump's `lumpVariables`, then the session, then the call. A string `command` runs with `sh -c`. Neither `agent` nor `shell` throws on a failed call. Usage: [Write a workflow](../author/workflows.md).

## Command

`AgentCommandFn` is the `command` of a command module, or an inline `command`. It turns one `agent.prompt()` call into the process to run.

```ts command.ts
type AgentCommandFn<Options extends JsonObject = JsonObject> = (
  input: AgentCommandInput<Options>,
) => MaybePromise<CommandDescriptor | null | undefined | void>

interface AgentCommandInput<Options extends JsonObject = JsonObject> {
  prompt: string
  sessionId: string // always given
  model?: string // layered: the call, the session, lumpVariables.model
  extraArgs?: string[] // layered like model
  options: Partial<Options> // layered per top-level key; {} when none is set
  context: Context
  lumpVariables: LumpVariables
  projectRoot: string
  workspacePath: string
}
```

`command` on a lump or a session may be a tag, a lump-relative `.ts`/`.js` path, an `AgentCommandModule`, or an `AgentCommandFn` inline (JS/TS). Return `{ executable, args }` to run; `null` / `undefined` / nothing to **skip** (no process). `keepHistory` is not written for a skip.

## Lifecycle

```ts lifecycle.ts
type DisabledFn = () => MaybePromise<boolean>

type BranchFn<V = LumpVariables> = (params: {
  contextList: Context[]
  contextRunStateList: ContextRunState[]
  lumpVariables: V
}) => MaybePromise<string>

type SetupFn<V = LumpVariables> = (params: {
  contextList: Context[]
  lumpVariables: V
  currentContextIndex: number
}) => MaybePromise<Maybe<Partial<{
  contextRunState: ContextRunState
  sessionId: string
}>>>

type TeardownFn<V = LumpVariables> = (params: {
  lumpVariables: V
  contextList: Context[]
  contextRunState: ContextRunState
  currentContextIndex: number
}) => MaybePromise<void>

type PostSetupWorkspaceFn<V = LumpVariables> = (input: {
  baseBranch: string
  branchName: string
  contextList: Context[]
  workspacePath: string
  executionWorkspacePath: string
  workspaceStrategy: 'checkout' | 'worktree' // always 'worktree' on a worker clone
  projectRoot: string
  lumpVariables: V
}) => MaybePromise<{ command?: string } | void>
```

`PostTeardownWorkspaceFn` takes the same input. `command` is a shell fragment in `workspacePath`. Empty / omitted means no extra command. No `setupWorkspaceFn` / `teardownWorkspaceFn` / `gitCommitMessageFn` in lump config.

## Command module

A module file exports the fields of `AgentCommandModule` by name.

```ts module.ts
interface AgentCommandModule<Options extends JsonObject = JsonObject> {
  command: AgentCommandFn<Options>
  setup?: SetupFn
  teardown?: TeardownFn
  createSession?: (input: {
    lumpVariables: LumpVariables
    model?: string
    workspacePath: string
  }) => Promise<string>
}
```

`Options` types the `options` a call passes and `command` reads. Each preset's is exported from `lumpcode` as `<Preset>PresetOptions` (`ClaudeCodePresetOptions`, …): `{ permissions?, outputDetail? }`. `command` receives the prompt's `sessionId`. Use that id as the chat. `setup` may return `sessionId`: the chat it created, and the default session for `agent.prompt()`. `createSession` opens a further chat. A module without `createSession` still runs; Lumpcode supplies a UUID.

`defineCommand<Options>` / `defineCommandSetup` / `defineCommandTeardown` / `defineCommandModule<Options>` from `lumpcode`. When hooks run: [advanced](advanced.md). Preset option bags: [agents](../author/agents.md).
