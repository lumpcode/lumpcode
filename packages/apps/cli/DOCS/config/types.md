# Types

Workflow, hook, and config shapes for `config.ts`. Each `*Fn` field is an inline function in JS/TS, or a path to a module whose default export matches.

`Maybe<T>` is `T | null | undefined`. `MaybePromise<T>` is `T | Promise<T>`. Paths in `*Fn` fields are relative to the lump folder. Prefer `defineConfig` from `@lumpcode/cli-utils`. Refine bags with `defineConfig<V, SV>`.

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
type WorkflowFn<V = LumpVariables, SV = StepVariables> = (
  input: WorkflowInput<V>,
) => Promise<WorkflowResult<SV> | void>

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

interface WorkflowResult<SV = StepVariables> {
  succeeded?: boolean // default true; false still pushes, marked failing
  push?: boolean // default true; false: no commit, no push, context stays toDo
  message?: string
  variables?: SV // stored in the context's history
}

interface Agent {
  session(options?: SessionOptions & { command?: AgentCommand }): Promise<AgentSession>
  session(command: AgentCommand, options?: SessionOptions): Promise<AgentSession>
  prompt(text: string, options?: PromptOptions): Promise<AgentResult> // default command, default session
}

interface AgentSession {
  readonly command: string // preset tag, or the CommandFn's commandName
  readonly sessionId: string
  prompt(text: string, options?: PromptOptions): Promise<AgentResult>
}

type AgentCommand = string | CommandFn // a preset tag, or a command function

interface PromptOptions {
  model?: string // overrides lumpVariables.model
  permissions?: Record<string, unknown> // overrides lumpVariables.agentPermissions
  extraArgs?: string[] // overrides lumpVariables.extraArgs
  timeoutMillis?: number // this call only
  label?: string // transcript and history; default: first prompt line
}

interface SessionOptions extends PromptOptions {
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
```

Options layer: the lump's `lumpVariables`, then the session, then the call. A string `command` runs with `sh -c`. Neither `agent` nor `shell` throws on a failed call. Usage: [Write a workflow](../author/workflows.md).

## Command and prompt

`CommandFn` is what a command module or an inline `command` exports. `PromptFn` and `PostCommandExecFn` belong to [steps](../author/steps.md) (deprecated, removed in 0.12).

```ts command.ts
type PromptFn<V = LumpVariables, SV = StepVariables> = (params: {
  context: Context
  stepIndex: number | number[]
  contextRunState: ContextRunState
  lumpVariables: V
  stepVariables?: SV
}) => MaybePromise<string>

type CommandFn<V = LumpVariables, SV = StepVariables> = (params: {
  context: Context
  prompt: string
  stepIndex: number | number[]
  contextRunState: ContextRunState
  lumpVariables: V
  stepVariables?: SV
  projectRoot: string
  workspacePath: string
  sessionId?: string // workflow prompt; absent for steps
}) => MaybePromise<{ executable: string; args: string[]; env?: Record<string, string> } | null | undefined | void>

type PostCommandExecFn<V = LumpVariables, SV = StepVariables> = (input: {
  commandResult: string
  commandSucceeded: boolean
  context: Context
  prompt: string
  stepIndex: number | number[]
  contextRunState: ContextRunState
  lumpVariables: V
  stepVariables?: SV
  projectRoot: string
}) => MaybePromise<Steps<V, SV> | null | undefined | void>
```

`command` on a step or lump may be a tag, a lump-relative `.ts`/`.js` path, or this `CommandFn` inline (JS/TS). Return `{ executable, args }` to run; `null` / `undefined` / nothing to **skip** (no process). `postCommandExecFn` still runs with an empty `commandResult` and `commandSucceeded: true`. `keepHistory` is not written for a skip. `postCommandExecFn` returns steps to run next, or `null` / `undefined` / nothing / `[]` to continue.

`promptFn` is not scanned for `{VAR}`. Nested dynamic steps get `stepIndex` as an array (`[1, 0]`). Steps returned from `postCommandExecFn` are runtime-only (`lump-plan` does not expand them).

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
  workspaceStrategy: 'checkout' | 'worktree'
  projectRoot: string
  lumpVariables: V
}) => MaybePromise<{ command?: string } | void>
```

`PostTeardownWorkspaceFn` takes the same input. `command` is a shell fragment in `workspacePath`. Empty / omitted means no extra command. No `setupWorkspaceFn` / `teardownWorkspaceFn` / `gitCommitMessageFn` in lump config.

## Command module

```ts module.ts
export const command: CommandFn
export const setup?: SetupFn
export const teardown?: TeardownFn
export const createSession?: (input: {
  lumpVariables: LumpVariables
  model?: string
  workspacePath: string
}) => Promise<string>
```

`command` receives `sessionId` when a workflow sends the prompt. Use that id as the chat. When `sessionId` is absent, keep the steps behavior (`newChat`, `chatIdIndex`, the setup chat). `setup` may return `sessionId`: the chat it created, and the default session for `agent.prompt()`. `createSession` opens a further chat. A module without `createSession` still runs; Lumpcode supplies a UUID.

`defineCommand` / `defineCommandSetup` / `defineCommandTeardown` / `defineCommandModule` from `@lumpcode/cli-utils`. When hooks run: [advanced](advanced.md). Preset option bags: [agents](../author/agents.md).
